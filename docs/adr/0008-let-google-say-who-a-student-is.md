# ADR 0008: Let Google say who a student is

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

A plan belonged to a random ID in one browser's cookie. A student who planned at home could not see the plan on their phone, and a cleared browser lost it. A Planner Copy carries a plan over by hand, and is as old as its last save. To keep one plan for several browsers, LoadLens has to know that the same student is asking.

## Decision

Signing in is optional, and Google says who the student is. The owner chose this over passkeys, which belong to one web address, and over a one-time code, which does not bring back a plan once every browser is cleared.

- **An Account is one more owner of saved data.** It has a random owner ID like a browser, so plans, revisions, the Canvas link and the yearly cleanup work for both without knowing which it is.
- **LoadLens stores the ID of the Google account, and no name or email address.** The address is in the cookie of the browser that signed in, to show the student which account is open.
- **A Sign-in is a random token in one browser's cookie, and the database has its hash.** A student can end every one of them from anywhere, and a copy of the database signs nobody in.
- **What the browser had saved moves into the account,** unless the account has a plan of its own. That one is then on screen, and the student decides what becomes of the other. LoadLens never merges two plans, because it cannot tell which of two changes was meant. Of two Canvas links the account's stays and the browser's is deleted, because no page would show the student a second one to disconnect.
- **The AI limits still count browsers and addresses.** An AI request then needs no look at the account, and signing in buys nobody more of the owner's budget.
- **The server speaks OpenID Connect by itself.** It is one page to send the browser to and one request for the answer. A library would bring more code into the Worker than that takes.

## Consequences

- The owner needs a client at Google. Without one nothing on the page speaks of accounts, and everything works as it did.
- Google learns who signs in to LoadLens, and when. It is not asked again until the next sign-in, so a student who is signed in can plan while Google is down.
- A student who loses their Google account loses the way to their plans. A Planner Copy is the way out.
- Whoever uses a browser that is still signed in sees the student's plans. **Sign out everywhere** ends that from another one.
- Each request for saved data of a signed-in browser reads one more row of the database.
- A second way to sign in would need its IDs kept apart from Google's.
