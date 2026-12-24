import { accountState } from "@/lib/server/account";
import { aiReceivers } from "@/lib/server/ai-provider";
import { incomingRequest } from "@/lib/server/request-signal";
import { AccountProvider } from "./Account";
import { AiConsentProvider } from "./AiConsent";
import { LoadLensApp } from "./LoadLensApp";

export default async function Home() {
  return (
    <AccountProvider account={await accountState(incomingRequest())}>
      <AiConsentProvider receivers={aiReceivers(process.env)}>
        <LoadLensApp />
      </AiConsentProvider>
    </AccountProvider>
  );
}
