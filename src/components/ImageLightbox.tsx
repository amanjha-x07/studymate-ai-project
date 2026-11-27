import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ZoomIn, ZoomOut } from 'lucide-react';

interface ImageLightboxProps {
  isOpen: boolean;
  src: string;
  alt: string;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  isOpen,
  src,
  alt,
  onClose,
}) => {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setZoomed(false);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen || !src) return null;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Full-size image preview: ${alt}`}
      onClick={onClose}
      className="no-print fixed inset-0 z-[100] flex flex-col bg-slate-950/92 backdrop-blur-sm"
    >
      {/* Top Action Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-slate-950/70 px-4 py-3 text-white sm:px-6"
      >
        <p className="min-w-0 truncate text-sm font-medium text-slate-200">
          {alt || 'Uploaded question image'}
        </p>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setZoomed((prev) => !prev)}
            aria-pressed={zoomed}
            aria-label={zoomed ? 'Zoom out image' : 'Zoom in image'}
            className="inline-flex h-11 min-w-[44px] touch-manipulation items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 text-xs font-semibold text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            {zoomed ? (
              <>
                <ZoomOut className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Fit</span>
              </>
            ) : (
              <>
                <ZoomIn className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Zoom</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close image preview"
            className="flex h-11 w-11 touch-manipulation items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white transition-colors hover:bg-white/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Scrollable Image Stage (uses m-auto instead of justify/items-center so zoomed edges remain scrollable) */}
      <div className="flex min-h-0 flex-1 overflow-auto p-3 touch-pan-x touch-pan-y sm:p-6">
        <img
          src={src}
          alt={alt}
          onClick={(e) => {
            e.stopPropagation();
            setZoomed((prev) => !prev);
          }}
          className={
            zoomed
              ? 'm-auto w-[160vw] max-w-none shrink-0 cursor-zoom-out rounded-lg bg-white object-contain shadow-2xl sm:w-auto sm:max-h-[165vh]'
              : 'm-auto max-h-[82dvh] max-w-full cursor-zoom-in rounded-xl bg-white object-contain shadow-2xl'
          }
        />
      </div>

      {/* Bottom Hint */}
      <div className="shrink-0 pb-3 text-center text-xs text-slate-400">
        Tap image to {zoomed ? 'fit screen' : 'zoom in'} · Tap outside or press Esc to close
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }

  return content;
};
