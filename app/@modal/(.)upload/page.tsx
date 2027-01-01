import { PageCopy } from "@/components/shell/page-copy";
import { Upload } from "../../(site)/(with-dock)/upload/upload";

export { generateMetadata } from "../../(site)/(with-dock)/upload/page";

export default function UploadOverlay() {
  return (
    <>
      <PageCopy page="upload" path="/upload" />
      <Upload intercepted />
    </>
  );
}
