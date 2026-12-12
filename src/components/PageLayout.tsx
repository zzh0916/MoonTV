import MobileBottomNav from './MobileBottomNav';
import TopNav from './TopNav';

interface PageLayoutProps {
  children: React.ReactNode;
  activePath?: string;
  /** 首页 Hero 全幅压在透明导航下时为 true，不加顶部间距 */
  hero?: boolean;
}

const PageLayout = ({
  children,
  activePath = '/',
  hero = false,
}: PageLayoutProps) => {
  return (
    <div className='w-full min-h-screen bg-[#141414] text-white'>
      <TopNav activePath={activePath} />

      <main
        className={`relative min-w-0 flex-1 ${hero ? '' : 'pt-14 md:pt-16'}`}
        style={{
          paddingBottom: 'calc(3.5rem + env(safe-area-inset-bottom))',
        }}
      >
        {children}
      </main>

      {/* 移动端底部导航 */}
      <div className='md:hidden'>
        <MobileBottomNav activePath={activePath} />
      </div>
    </div>
  );
};

export default PageLayout;
