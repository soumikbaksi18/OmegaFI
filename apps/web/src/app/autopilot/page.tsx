import { Adaptive } from "@/components/shell/layout";
import { Autopilot } from "@/components/screens/Autopilot";
import { AutopilotDesk } from "@/components/desktop/AutopilotDesk";

export default function Page() {
  return <Adaptive mobile={<Autopilot />} desktop={<AutopilotDesk />} />;
}
