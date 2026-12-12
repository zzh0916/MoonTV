import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface ScrollableRowProps {
  children: React.ReactNode;
}

export default function ScrollableRow({
  children,
}: ScrollableRowProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [showLeftScroll, setShowLeftScroll] = useState(false);
  const [showRightScroll, setShowRightScroll] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  const checkScroll = () => {
    if (containerRef.current) {
      const { scrollWidth, clientWidth, scrollLeft } = containerRef.current;

      // 计算是否需要左右滚动按钮
      const threshold = 1; // 容差值，避免浮点误差
      const canScrollRight =
        scrollWidth - (scrollLeft + clientWidth) > threshold;
      const canScrollLeft = scrollLeft > threshold;

      setShowRightScroll(canScrollRight);
      setShowLeftScroll(canScrollLeft);
    }
  };

  useEffect(() => {
    // 多次延迟检查，确保内容已完全渲染
    checkScroll();

    // 监听窗口大小变化
    window.addEventListener('resize', checkScroll);

    // 创建一个 ResizeObserver 来监听容器大小变化
    const resizeObserver = new ResizeObserver(() => {
      // 延迟执行检查
      checkScroll();
    });

    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('resize', checkScroll);
      resizeObserver.disconnect();
    };
  }, [children]); // 依赖 children，当子组件变化时重新检查

  // 添加一个额外的效果来监听子组件的变化
  useEffect(() => {
    if (containerRef.current) {
      // 监听 DOM 变化
      const observer = new MutationObserver(() => {
        setTimeout(checkScroll, 100);
      });

      observer.observe(containerRef.current, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class'],
      });

      return () => observer.disconnect();
    }
  }, []);



  const scrollByPage = (dir: 1 | -1) => {
    if (containerRef.current) {
      containerRef.current.scrollBy({
        left: dir * containerRef.current.clientWidth * 0.9,
        behavior: 'smooth',
      });
    }
  };

  return (
    <div
      className='relative group/row'
      onMouseEnter={() => {
        setIsHovered(true);
        checkScroll();
      }}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div
        ref={containerRef}
        className='flex gap-2 overflow-x-auto scrollbar-hide px-[4%] py-5 -my-3'
        onScroll={checkScroll}
      >
        {children}
      </div>
      {showLeftScroll && (
        <button
          onClick={() => scrollByPage(-1)}
          aria-label='向左滚动'
          className={`hidden sm:flex absolute left-0 top-0 bottom-0 w-[4%] min-w-10 z-40 items-center justify-center bg-black/50 text-white transition-opacity duration-200 hover:bg-black/70 ${
            isHovered ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <ChevronLeft className='w-8 h-8 transition-transform duration-200 hover:scale-125' />
        </button>
      )}
      {showRightScroll && (
        <button
          onClick={() => scrollByPage(1)}
          aria-label='向右滚动'
          className={`hidden sm:flex absolute right-0 top-0 bottom-0 w-[4%] min-w-10 z-40 items-center justify-center bg-black/50 text-white transition-opacity duration-200 hover:bg-black/70 ${
            isHovered ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <ChevronRight className='w-8 h-8 transition-transform duration-200 hover:scale-125' />
        </button>
      )}
    </div>
  );
}
