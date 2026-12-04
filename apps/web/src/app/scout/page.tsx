import { Adaptive } from "@/components/shell/layout";
import { Scout } from "@/components/screens/Scout";
import { ScoutDesk } from "@/components/desktop/ScoutDesk";

export default function Page() {
  return <Adaptive mobile={<Scout />} desktop={<ScoutDesk />} />;
}
