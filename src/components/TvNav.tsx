'use client';

import { useEffect } from 'react';

/**
 * 电视/遥控器方向键导航：方向键在可点击元素间按空间位置移动焦点，
 * 回车确认，Esc/退格返回。
 * 避让播放器页快捷键、输入框、已阻止默认行为的事件以及全屏弹窗。
 */
export default function TvNav() {
  useEffect(() => {
    const selector =
      'a[href], button:not([disabled]), [role="button"], input, select, textarea, [tabindex]:not([tabindex="-1"])';

    const visible = (el: HTMLElement) => {
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.bottom > 0 &&
        r.top < window.innerHeight * 2
      );
    };

    const hasOpenModal = () =>
      Boolean(
        document.querySelector(
          '[role="dialog"], [aria-modal="true"], .swal2-container'
        )
      );

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inField =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (inField) return;

      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (hasOpenModal()) return;
        if (window.location.pathname !== '/') {
          e.preventDefault();
          window.history.back();
        }
        return;
      }

      // 播放页方向键留给播放器快进/快退与音量调节
      if (window.location.pathname === '/play') return;

      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        return;
      }
      const items = Array.from(
        document.querySelectorAll<HTMLElement>(selector)
      ).filter(visible);
      if (items.length === 0) return;

      const current = document.activeElement as HTMLElement | null;
      if (!current || !items.includes(current)) {
        e.preventDefault();
        items[0].focus();
        items[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      const cr = current.getBoundingClientRect();
      const cx = cr.left + cr.width / 2;
      const cy = cr.top + cr.height / 2;
      let best: HTMLElement | null = null;
      let bestScore = Infinity;
      for (const el of items) {
        if (el === current) continue;
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const dx = x - cx;
        const dy = y - cy;
        let primary = 0;
        let secondary = 0;
        if (e.key === 'ArrowRight') {
          if (dx <= 4) continue;
          primary = dx;
          secondary = Math.abs(dy);
        } else if (e.key === 'ArrowLeft') {
          if (dx >= -4) continue;
          primary = -dx;
          secondary = Math.abs(dy);
        } else if (e.key === 'ArrowDown') {
          if (dy <= 4) continue;
          primary = dy;
          secondary = Math.abs(dx);
        } else {
          if (dy >= -4) continue;
          primary = -dy;
          secondary = Math.abs(dx);
        }
        const score = primary + secondary * 2;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
      if (best) {
        e.preventDefault();
        best.focus();
        best.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return null;
}
