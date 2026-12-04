import { Adaptive } from "@/components/shell/layout";
import { Strategies } from "@/components/screens/Strategies";
import { StrategiesDesk } from "@/components/desktop/StrategiesDesk";

export default function Page() {
  return <Adaptive mobile={<Strategies />} desktop={<StrategiesDesk />} />;
}
