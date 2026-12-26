import { useRef, useState, type ChangeEvent } from "react";
import { savesChanges, type PersistenceStatus, type PlannerStateScope } from "@/lib/loadlens/persistence";
import {
  LARGEST_PLANNER_FILE,
  plannerFile,
  readPlannerFile,
  type PlannerStates,
} from "@/lib/loadlens/planner-file";
import { useAccount } from "./Account";
import { ActionCard } from "./ActionCard";

/** How long the browser has to take the file before its address stops working. */
const DOWNLOAD_MS = 60_000;

/**
 * Saves a planner's `contents` to a file, and loads such a file in their place.
 * It asks first when that would replace the student's own work. A page that
 * saves nothing can still save a copy, but loads none, because a copy that is
 * on screen and not stored looks safe and is not.
 */
export function PlannerCopy<S extends PlannerStateScope>({
  contents,
  hasOwnWork,
  onLoad,
  planner,
  state,
  status,
}: {
  /** What the student has here, in a word or two that follow "your". */
  contents: string;
  hasOwnWork: boolean;
  onLoad: (state: PlannerStates[S]) => void;
  planner: S;
  state: PlannerStates[S];
  status: PersistenceStatus;
}) {
  const isSignedIn = useAccount().email !== null;
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const canLoad = status !== "load-failed" && status !== "outdated";

  function show({ notice = "", problem = "" }: { notice?: string; problem?: string }) {
    setNotice(notice);
    setProblem(problem);
  }

  function save() {
    const { name, text } = plannerFile(planner, state, Date.now());
    const file = new Blob([text], { type: "application/json" });
    // A copy that does not load again is worse than none.
    if (file.size > LARGEST_PLANNER_FILE || "problem" in readPlannerFile(planner, text)) {
      show({ problem: `LoadLens cannot put your ${contents} in a file.` });
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), DOWNLOAD_MS);
    show({ notice: `Your browser saves the copy as ${name}.` });
  }

  async function load({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const file = input.files?.[0];
    if (!file) return;
    // The browser would not report the same file when it is chosen again.
    input.value = "";
    if (file.size > LARGEST_PLANNER_FILE) {
      show({ problem: "This file is too large to be a copy that LoadLens saved." });
      return;
    }
    const read = readPlannerFile(planner, await file.text().catch(() => ""));
    if ("problem" in read) {
      show(read);
      return;
    }
    show({});
    if (hasOwnWork && !window.confirm(
      `Replace your ${contents} with the copy in your file? To go back later, cancel and save a copy of what you have first.`,
    )) return;
    onLoad(read.state);
    show({ notice: "Loaded. What you see above now comes from your file." });
    window.scrollTo({ top: 0 });
  }

  return (
    <ActionCard
      actions={
        <>
          {canLoad && (
            <button className="ghost-button" onClick={() => fileRef.current?.click()} type="button">
              Load a copy
            </button>
          )}
          <button className="ghost-button" onClick={save} type="button">
            Save a copy
          </button>
          <input accept=".json,application/json" hidden onChange={load} ref={fileRef} type="file" />
        </>
      }
      kicker="Your own copy"
      title={`Keep your ${contents} in a file`}
      titleId="planner-copy-title"
    >
      <p>
        {!savesChanges(status)
          ? "LoadLens is not saving your changes here at the moment. A copy in a file keeps what you see."
          : isSignedIn
            ? `LoadLens saves your ${contents} in your account. With a copy in a file you can come back to it later.`
            : `LoadLens saves your ${contents} for this browser only. With a copy in a file you can go on in another browser, or come back to it later.`}
      </p>
      <p role="status">{notice}</p>
      {problem && <p className="form-error" role="alert">{problem}</p>}
    </ActionCard>
  );
}
