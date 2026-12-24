import { aiReceivers } from "@/lib/server/ai-provider";
import { AiConsentProvider } from "./AiConsent";
import { LoadLensApp } from "./LoadLensApp";

export default function Home() {
  return (
    <AiConsentProvider receivers={aiReceivers(process.env)}>
      <LoadLensApp />
    </AiConsentProvider>
  );
}
