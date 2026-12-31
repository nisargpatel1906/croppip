export interface PiPPlaceholderHandle {
  element: HTMLDivElement;
  restore: () => void;
}

export interface PiPPlaceholderOptions {
  onReturnToTab: () => void;
  insertBeforeVideo?: boolean;
}

/**
 * Mounts an interactive dark Picture-in-Picture placeholder screen in the video's
 * original DOM slot, hides sibling ambient-glow videos inside the same player box,
 * and provides a one-click "Return Video to Tab" button.
 */
export function mountPiPPlaceholder(
  video: HTMLVideoElement,
  options: PiPPlaceholderOptions,
): PiPPlaceholderHandle {
  const originalParent = video.parentNode;
  const originalParentEl = video.parentElement;
  const originalNextSibling = video.nextSibling;
  const originalRect = video.getBoundingClientRect();
  const parentRect = originalParentEl?.getBoundingClientRect();

  const placeholder = document.createElement('div');
  placeholder.setAttribute('data-croppip-placeholder', 'true');

  const minW = Math.max(1, Math.round(originalRect.width));
  const minH = Math.max(1, Math.round(originalRect.height));
  const parentHasFullBox =
    !!parentRect &&
    originalRect.width > 0 &&
    originalRect.height > 0 &&
    parentRect.width >= minW * 0.8 &&
    parentRect.height >= minH * 0.8;

  const baseStyles = [
    'z-index: 2147483640',
    'background: #08080a',
    'color: rgba(255, 255, 255, 0.88)',
    'display: flex',
    'flex-direction: column',
    'align-items: center',
    'justify-content: center',
    'gap: 12px',
    'padding: 16px',
    'box-sizing: border-box',
    'overflow: hidden',
    'font: 500 13px/1.4 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    'border-radius: 10px',
    'border: 1px solid rgba(255, 255, 255, 0.08)',
  ];

  // If mounted over a still-connected video (Canvas fallback) or a 0px-height wrapper (YouTube .html5-video-container),
  // match the actual video box instead of inset:0 height:100% which collapses when parent height is 0.
  if ((options.insertBeforeVideo || !parentHasFullBox) && originalParent && originalRect.width > 0 && originalRect.height > 0) {
    if (parentHasFullBox) {
      baseStyles.unshift('position: absolute', 'inset: 0', 'width: 100%', 'height: 100%');
    } else {
      const relLeft = parentRect ? Math.round(originalRect.left - parentRect.left) : 0;
      const relTop = parentRect ? Math.round(originalRect.top - parentRect.top) : 0;
      baseStyles.unshift(
        'position: absolute',
        `left: ${relLeft}px`,
        `top: ${relTop}px`,
        `width: ${minW}px`,
        `height: ${minH}px`,
      );
    }
  } else {
    baseStyles.unshift(
      'position: relative',
      'width: 100%',
      `height: ${minH}px`,
      'min-width: 100%',
      'min-height: 100%',
      'max-width: 100%',
    );
  }

  placeholder.style.cssText = baseStyles.join(';');

  const iconSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  iconSvg.setAttribute('viewBox', '0 0 24 24');
  iconSvg.setAttribute('width', '28');
  iconSvg.setAttribute('height', '28');
  iconSvg.setAttribute('fill', 'none');
  iconSvg.setAttribute('stroke', 'rgba(255,255,255,0.65)');
  iconSvg.setAttribute('stroke-width', '1.7');
  iconSvg.setAttribute('stroke-linecap', 'round');
  iconSvg.setAttribute('stroke-linejoin', 'round');

  const outerRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  outerRect.setAttribute('x', '2');
  outerRect.setAttribute('y', '4');
  outerRect.setAttribute('width', '20');
  outerRect.setAttribute('height', '15');
  outerRect.setAttribute('rx', '2.5');

  const innerRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  innerRect.setAttribute('x', '12.5');
  innerRect.setAttribute('y', '11');
  innerRect.setAttribute('width', '7.5');
  innerRect.setAttribute('height', '5.5');
  innerRect.setAttribute('rx', '1.2');
  innerRect.setAttribute('fill', 'rgba(10, 132, 255, 0.85)');
  innerRect.setAttribute('stroke', 'none');

  iconSvg.append(outerRect, innerRect);

  const label = document.createElement('div');
  label.textContent = 'Playing in Picture-in-Picture';
  label.style.cssText = 'font-size: 13px; font-weight: 500; color: rgba(255, 255, 255, 0.72); text-align: center;';

  const returnBtn = document.createElement('button');
  returnBtn.type = 'button';
  returnBtn.dataset.action = 'return-to-tab';
  returnBtn.textContent = 'Return Video to Tab';
  returnBtn.style.cssText = [
    'appearance: none',
    'border: 1px solid rgba(255, 255, 255, 0.16)',
    'background: rgba(255, 255, 255, 0.1)',
    'color: #ffffff',
    'border-radius: 9999px',
    'padding: 7px 14px',
    'font: 600 12px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    'cursor: pointer',
    'pointer-events: auto',
  ].join(';');
  returnBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    options.onReturnToTab();
  });

  placeholder.append(iconSvg, label, returnBtn);

  // Hide sibling ambient-glow / overlay <video> elements inside the immediate player container
  const hiddenSiblings: Array<{ el: HTMLElement; prevCss: string }> = [];
  const parent1 = video.parentElement;
  const parent2 = parent1?.parentElement;
  const playerBox =
    parent2 && parent2 !== document.body && parent2 !== document.documentElement
      ? parent2
      : parent1;
  if (playerBox && playerBox !== document.body && playerBox !== document.documentElement) {
    for (const sib of playerBox.querySelectorAll('video')) {
      if (sib === video) continue;
      const sibRect = sib.getBoundingClientRect();
      // Only hide ambient/overlapping player videos matching the player region
      if (
        sibRect.width >= minW * 0.6 &&
        sibRect.height >= minH * 0.6 &&
        Math.abs(sibRect.left - originalRect.left) < 180
      ) {
        hiddenSiblings.push({ el: sib, prevCss: sib.style.cssText });
        sib.style.setProperty('opacity', '0', 'important');
        sib.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  }

  if (originalParent) {
    if (options.insertBeforeVideo && video.parentNode === originalParent) {
      originalParent.insertBefore(placeholder, video);
    } else {
      originalParent.insertBefore(placeholder, originalNextSibling);
    }
  }

  return {
    element: placeholder,
    restore: () => {
      for (const item of hiddenSiblings) {
        item.el.style.cssText = item.prevCss;
      }
      hiddenSiblings.length = 0;
      if (placeholder.parentNode) {
        placeholder.remove();
      }
    },
  };
}
