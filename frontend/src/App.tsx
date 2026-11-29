import DatasetList from "./pages/DatasetList";
import Upload from "./pages/Upload";
import Viewer from "./pages/Viewer";
import { appHref } from "./api/client";

function route() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";

  if (path === "/") {
    return <DatasetList />;
  }
  if (path === "/upload") {
    return <Upload />;
  }

  const viewerMatch = path.match(/^\/datasets\/(\d+)\/viewer$/);
  if (viewerMatch) {
    return <Viewer datasetId={Number(viewerMatch[1])} />;
  }

  return (
    <main className="page-shell">
      <h1>페이지를 찾을 수 없습니다</h1>
      <a href={appHref("/")}>목록으로 돌아가기</a>
    </main>
  );
}

export default function App() {
  return route();
}
