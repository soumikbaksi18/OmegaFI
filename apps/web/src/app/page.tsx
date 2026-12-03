import { Adaptive } from "@/components/shell/layout";
import { Welcome } from "@/components/screens/Welcome";
import { Landing } from "@/components/desktop/Landing";

export default function Page() {
  return <Adaptive mobile={<Welcome />} desktop={<Landing />} />;
}
