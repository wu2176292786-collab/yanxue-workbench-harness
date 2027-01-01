/** 研学标书前端入口：插件内部路由 #/study-bid/...，身份完全由宿主工作台提供，不设独立登录门。 */
import { useEffect, useState, type ReactNode } from 'react';
import { BidProjectsPage } from './pages/BidProjectsPage.tsx';
import { BidUploadPage } from './pages/BidUploadPage.tsx';
import { BidAnalysisPage } from './pages/BidAnalysisPage.tsx';
import { BidDraftPage } from './pages/BidDraftPage.tsx';
import { parseBidRoute } from './route.ts';

function useBidRoute(): string[] {
  const [hash, setHash] = useState<string>(() => (typeof window === 'undefined' ? '' : window.location.hash));
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parseBidRoute(hash);
}

const noop = () => undefined;

export function BidApp() {
  const segs = useBidRoute();
  let page: ReactNode;
  if (segs.length === 0) {
    page = <BidProjectsPage onAuthRequired={noop} />;
  } else if (segs.length === 2 && segs[1] === 'upload') {
    page = <BidUploadPage key={segs[0]} projectId={segs[0]!} onAuthRequired={noop} />;
  } else if (segs.length === 2 && segs[1] === 'analysis') {
    page = <BidAnalysisPage key={segs[0]} projectId={segs[0]!} onAuthRequired={noop} />;
  } else if (segs.length === 2 && segs[1] === 'draft') {
    page = <BidDraftPage key={segs[0]} projectId={segs[0]!} onAuthRequired={noop} />;
  } else {
    page = (
      <div className="bid-page">
        <div className="bid-card">
          <div className="bid-empty">
            页面不存在。<a href="#/study-bid">返回研学标书项目列表</a>
          </div>
        </div>
      </div>
    );
  }
  return <div className="bid-shell" data-study-bid="">{page}</div>;
}
