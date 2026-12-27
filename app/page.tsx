import { AccountProvider } from "./Account";
import { AiConsentProvider } from "./AiConsent";
import { LoadLensApp } from "./LoadLensApp";
import { OpeningProvider } from "./Opening";

/** The same page for everybody. What is a student's own comes with the answers to its requests. */
export default function Home() {
  return (
    <OpeningProvider>
      <AccountProvider>
        <AiConsentProvider>
          <LoadLensApp />
        </AiConsentProvider>
      </AccountProvider>
    </OpeningProvider>
  );
}
