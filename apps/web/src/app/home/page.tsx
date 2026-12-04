import { Adaptive } from "@/components/shell/layout";
import { Home } from "@/components/screens/Home";
import { Overview } from "@/components/desktop/Overview";

export default function Page() {
  return <Adaptive mobile={<Home />} desktop={<Overview />} />;
}
