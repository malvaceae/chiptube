import { Upload } from "../../(site)/(with-dock)/upload/upload";

export { generateMetadata } from "../../(site)/(with-dock)/upload/page";

export default function UploadOverlay() {
  return <Upload intercepted />;
}
