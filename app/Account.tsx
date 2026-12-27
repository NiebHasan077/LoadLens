import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { isAccountAction, type AccountAction, type AccountState } from "@/lib/loadlens/account";
import {
  savesChanges,
  showsStoredPlanner,
  type PersistenceStatus,
  type PlannerStateScope,
} from "@/lib/loadlens/persistence";
import { saveAll } from "@/lib/loadlens/planner-store";
import { ActionCard } from "./ActionCard";
import { agreedNotice, trustAgreedNotice } from "./agreed-notice";
import { browserValue } from "./browser-value";
import { useOpening } from "./Opening";
import { lastLook } from "./weekly-planner/useCanvasCalendar";
import { openGuide } from "./weekly-planner/useSetupGuide";

type AccountOnPage = {
  /** Null until the server has said how things stand, and also when it could not. */
  account: AccountState | null;
  /** What the student has just asked for and LoadLens could not do. */
  failed: AccountAction | null;
};

const AccountContext = createContext<AccountOnPage | null>(null);

export function useAccount() {
  const account = useContext(AccountContext);
  if (!account) throw new Error("useAccount needs an AccountProvider around it");
  return account;
}

/** What the address says that LoadLens could not do (lib/server/account.ts). The planners show it once they are there. */
function failedAction(): AccountAction | null {
  // There is no address where the page is first drawn.
  if (typeof window === "undefined") return null;
  const action = new URLSearchParams(window.location.search).get("failed");
  return isAccountAction(action) ? action : null;
}

/** Whom this browser was last signed in as, or null when it was signed out. */
const lastAccount = browserValue("loadlens-account");

/**
 * Tells the page about the student's account. A page that opens under another
 * account than the last one forgets what the browser remembered for that
 * student. Every other tab still shows their plans, so it loads again.
 */
export function AccountProvider({ children }: { children: ReactNode }) {
  const account = useOpening()?.account ?? null;
  const [failed] = useState(failedAction);
  /** As `lastAccount` keeps it, or undefined while it is not known. */
  const current = account ? account.email === null ? null : `Signed in ${account.email}` : undefined;

  // The planners remember something for the new student in effects of their own, which run after this one.
  useLayoutEffect(() => {
    if (current === undefined) return;
    const last = lastAccount.read();
    if (last !== current) {
      lastLook.keep(null);
      openGuide.keep(null);
      // A student who signs in has agreed to it in this browser themselves.
      if (last !== null) agreedNotice.keep(null);
      lastAccount.keep(current);
    }
    trustAgreedNotice();
    return lastAccount.subscribe(() => {
      if (lastAccount.read() !== current) window.location.reload();
    });
  }, [current]);

  useEffect(() => {
    // The address says what the student has just done. A reload is not that again.
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  return <AccountContext value={{ account, failed }}>{children}</AccountContext>;
}

const PLANS: Record<PlannerStateScope, string> = { courses: "course draft", weekly: "week" };

/** What leaves this browser to whoever comes next. */
const LEAVES: readonly AccountAction[] = ["sign-out", "sign-out-everywhere", "delete-account"];

/** Asks before the page goes away with changes that did not reach the server. */
function agreesToLose(planners: PlannerStateScope[]) {
  const plans = planners.map((planner) => PLANS[planner]).join(" and your ");
  return window.confirm(
    `LoadLens could not save your last changes to your ${plans}. They are lost when you go on. To keep them, cancel and save a copy of your ${plans} first.`,
  );
}

/** A button that sends one of the forms of lib/server/account.ts, after a question where it cannot be undone. */
function AccountButton({
  action,
  children,
  className = "ghost-button",
  planner,
  question,
}: {
  action: AccountAction;
  children: ReactNode;
  className?: string;
  planner?: PlannerStateScope;
  question?: string;
}) {
  return (
    <form
      action="/api/account"
      method="post"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        if (question && !window.confirm(question)) return;
        // A change of the last moment still belongs to whom the page is open for.
        const unsaved = await saveAll();
        // Whoever deletes the account has agreed to lose what is in it.
        if (unsaved.length > 0 && action !== "delete-account" && !agreesToLose(unsaved)) return;
        // Whoever comes next has agreed to nothing, and their page may not learn that they are somebody else.
        if (LEAVES.includes(action)) agreedNotice.keep(null);
        form.submit();
      }}
    >
      <input name="action" type="hidden" value={action} />
      {planner && <input name="planner" type="hidden" value={planner} />}
      <button className={className} type="submit">{children}</button>
    </form>
  );
}

/** Looks as Google asks of every button that leads to its sign-in. */
function GoogleButton() {
  return <AccountButton action="sign-in" className="google-button">Sign in with Google</AccountButton>;
}

/** Leads from the top bar to the account's card, and says whose account is open. */
export function AccountLink() {
  const { account } = useAccount();
  if (!account || (account.email === null && !account.canSignIn)) return null;
  return (
    <a className="account-link" href="#account-title">
      {account.email === null ? "Sign in" : account.email || "Your account"}
    </a>
  );
}

export const NOT_SAVING = "LoadLens is not saving your changes here at the moment.";

/** Where a student signs in and out, below both planners. */
export function AccountCard({ status }: { status: PersistenceStatus }) {
  const { account } = useAccount();
  if (!account) return null;
  const { canSignIn, email } = account;
  if (email === null) {
    return canSignIn && (
      <ActionCard
        actions={<GoogleButton />}
        kicker="Your account"
        title="Keep your planners in an account"
        titleId="account-title"
      >
        <p>
          {savesChanges(status)
            ? "LoadLens saves your week and your course draft for this browser only. Sign in, and they move to your account. Then sign in on your phone or another computer, and they are there too."
            : `${NOT_SAVING} Sign in, and what it has saved for this browser moves to your account. Then sign in on your phone or another computer, and it is there too.`}
        </p>
        <p>
          LoadLens stores the ID of your Google account. Your email address stays in this browser, to show you which account is open.
        </p>
      </ActionCard>
    );
  }
  return (
    <ActionCard
      actions={
        <>
          <AccountButton action="sign-out">Sign out</AccountButton>
          <AccountButton action="sign-out-everywhere">Sign out everywhere</AccountButton>
          <AccountButton
            action="delete-account"
            className="ghost-button danger-button"
            question="Delete your account? Your week, your course draft and your Canvas link are deleted in every browser. This cannot be undone. To keep your plans, cancel and save a copy of both planners first."
          >
            Delete account
          </AccountButton>
        </>
      }
      kicker="Your account"
      title={email ? `Signed in as ${email}` : "Signed in with Google"}
      titleId="account-title"
    >
      <p>
        {savesChanges(status)
          ? "LoadLens saves your week and your course draft in your account. Sign in to it in another browser, and they are there too."
          : `${NOT_SAVING} Sign in to your account in another browser, and what it has saved is there too.`}
        {" When others use this browser, sign out: nothing of your account stays here."}
      </p>
    </ActionCard>
  );
}

const FAILURES: Record<AccountAction, string> = {
  "delete-account": "LoadLens could not delete your account",
  "delete-browser-plan": "LoadLens could not delete what this browser kept",
  "sign-in": "LoadLens could not sign you in",
  "sign-out": "LoadLens could not sign you out",
  "sign-out-everywhere": "LoadLens could not sign you out everywhere",
  "use-browser-plan": "LoadLens could not move what this browser kept into your account",
};

/**
 * What a student should know or decide about their account before they go on
 * planning. They choose between two plans only while they see the account's.
 */
export function AccountNews({ planner, status }: { planner: PlannerStateScope; status: PersistenceStatus }) {
  const { account, failed } = useAccount();
  const keptAt = account?.browserPlans[planner];
  const plan = PLANS[planner];
  return (
    <>
      {failed && (
        <div role="alert">
          <ActionCard
            actions={failed === "sign-in" && <GoogleButton />}
            kicker="Your account"
            title={FAILURES[failed]}
            titleId="account-failure-title"
          >
            <p>Nothing was changed. Try again in a minute.</p>
          </ActionCard>
        </div>
      )}
      {keptAt && showsStoredPlanner(status) && (
        <ActionCard
          actions={
            <>
              <AccountButton
                action="use-browser-plan"
                planner={planner}
                question={`Replace the ${plan} in your account with the one that this browser kept? To go back later, cancel and save a copy of the ${plan} below first.`}
              >
                Use the {plan} of this browser
              </AccountButton>
              <AccountButton
                action="delete-browser-plan"
                planner={planner}
                question={`Delete the ${plan} that this browser kept? This cannot be undone.`}
              >
                Delete it
              </AccountButton>
            </>
          }
          kicker="Your account"
          title={`This browser has a ${plan} that is not in your account`}
          titleId="browser-plan-title"
        >
          <p>
            Below is the {plan} of your account. The other one was saved here before you signed in, last on {savedOn(keptAt)}. Sign out to look at it.
          </p>
        </ActionCard>
      )}
    </>
  );
}

/** `time` is in UTC, as SQLite writes it. */
function savedOn(time: string) {
  return new Date(`${time.replace(" ", "T")}Z`)
    .toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
}
