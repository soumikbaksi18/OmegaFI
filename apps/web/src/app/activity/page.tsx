import { Adaptive } from "@/components/shell/layout";
import { Activity } from "@/components/screens/Activity";
import { ActivityDesk } from "@/components/desktop/ActivityDesk";

export default function Page() {
  return <Adaptive mobile={<Activity />} desktop={<ActivityDesk />} />;
}
