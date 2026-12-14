import React, { useState, useEffect, useRef } from 'react';
import { Loader2, Gamepad2 } from 'lucide-react';

interface SafeImageProps {
  src?: string;
  alt?: string;
  className?: string;
  imgClassName?: string;
  fallbackSrc?: string;
  objectFit?: 'cover' | 'contain' | 'fill' | 'none' | 'scale-down';
  showLoader?: boolean;
  loading?: 'lazy' | 'eager';
}

const PRIMARY_LOGO = "/logo.png";
const VECTOR_LOGO = "/logo.svg";
const DEFAULT_GAMING_WALLPAPER = "/images/regenerated_image_1791755547255.png";

// Module-level memory of already-loaded image URLs so navigating back to Home never flashes skeletons/spinners
const loadedImageUrls = new Set<string>();

const OBJECT_FIT_MAP: Record<string, string> = {
  cover: 'object-cover',
  contain: 'object-contain',
  fill: 'object-fill',
  none: 'object-none',
  'scale-down': 'object-scale-down'
};

/**
 * Normalizes image paths to ensure instant loading & compatibility with:
 * - Vite dev & production builds
 * - Android WebView / APK (direct static assets)
 * - Mobile browsers & CDN caches
 * - Preserves real user-uploaded ImgBB URLs while replacing the known dead test URL
 */
export function normalizeImagePath(path?: string): string {
  if (!path) return DEFAULT_GAMING_WALLPAPER;
  const p = path.trim();
  if (!p) return DEFAULT_GAMING_WALLPAPER;

  // Fix only the specific dead ibb.co Free Fire test URL
  if (p.includes('i.ibb.co/v4v8Q5N/freefire.jpg')) {
    return DEFAULT_GAMING_WALLPAPER;
  }

  // Convert old /src/assets/images/ or src/assets/images/ to public /images/
  if (p.startsWith('/src/assets/images/')) {
    return '/images/' + p.slice('/src/assets/images/'.length);
  }
  if (p.startsWith('src/assets/images/')) {
    return '/images/' + p.slice('src/assets/images/'.length);
  }
  if (p.startsWith('src/assets/')) {
    return '/' + p;
  }
  if (p.startsWith('images/')) {
    return '/' + p;
  }
  return p;
}

const SafeImage = React.memo(function SafeImage({ 
  src, 
  alt = "Image", 
  className = "", 
  imgClassName = "",
  fallbackSrc,
  objectFit = 'cover',
  showLoader = true,
  loading = 'lazy',
}: SafeImageProps) {
  const initialSrc = normalizeImagePath(src);
  const [currentSrc, setCurrentSrc] = useState<string>(initialSrc);
  const [isLoading, setIsLoading] = useState<boolean>(() => !loadedImageUrls.has(initialSrc));
  const [hasError, setHasError] = useState(false);
  const [retryStage, setRetryStage] = useState(0);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const normalized = normalizeImagePath(src);
    if (normalized === currentSrc) {
      if (loadedImageUrls.has(normalized) || (imgRef.current?.complete && imgRef.current.naturalWidth > 0)) {
        loadedImageUrls.add(normalized);
        setIsLoading(false);
      }
      return;
    }

    setCurrentSrc(normalized);
    setHasError(false);
    setRetryStage(0);

    if (loadedImageUrls.has(normalized)) {
      setIsLoading(false);
    } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0 && imgRef.current.getAttribute('src') === normalized) {
      loadedImageUrls.add(normalized);
      setIsLoading(false);
    } else {
      setIsLoading(true);
    }
  }, [src, currentSrc]);

  // Check if image is already cached/complete immediately
  useEffect(() => {
    if (loadedImageUrls.has(currentSrc)) {
      setIsLoading(false);
      return;
    }
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      loadedImageUrls.add(currentSrc);
      setIsLoading(false);
    }
  }, [currentSrc]);

  const handleError = () => {
    if (retryStage === 0) {
      const targetFallback = fallbackSrc ? normalizeImagePath(fallbackSrc) : DEFAULT_GAMING_WALLPAPER;
      if (currentSrc !== targetFallback) {
        setRetryStage(1);
        setCurrentSrc(targetFallback);
        setIsLoading(!loadedImageUrls.has(targetFallback));
        return;
      }
      setRetryStage(1);
    }
    
    if (retryStage === 1) {
      if (currentSrc !== PRIMARY_LOGO) {
        setRetryStage(2);
        setCurrentSrc(PRIMARY_LOGO);
        setIsLoading(!loadedImageUrls.has(PRIMARY_LOGO));
        return;
      }
      setRetryStage(2);
    }

    if (retryStage === 2) {
      if (currentSrc !== VECTOR_LOGO) {
        setRetryStage(3);
        setCurrentSrc(VECTOR_LOGO);
        setIsLoading(!loadedImageUrls.has(VECTOR_LOGO));
        return;
      }
      setRetryStage(3);
    }

    setHasError(true);
    setIsLoading(false);
  };

  // Slow-network watchdog (12s) so slow 3G mobile networks can finish downloading without premature aborts
  useEffect(() => {
    if (!isLoading || hasError) return;
    const timer = setTimeout(() => {
      if (imgRef.current && !imgRef.current.complete) {
        handleError();
      } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
        loadedImageUrls.add(currentSrc);
        setIsLoading(false);
      }
    }, 12000);
    return () => clearTimeout(timer);
  }, [isLoading, currentSrc, hasError, retryStage]);

  const handleLoad = () => {
    loadedImageUrls.add(currentSrc);
    setIsLoading(false);
    setHasError(false);
  };

  const fitClass = OBJECT_FIT_MAP[objectFit] || 'object-cover';

  return (
    <div className={`relative overflow-hidden bg-neutral-900 ${className}`}>
      {/* Background / Placeholder during initial load only */}
      {isLoading && !hasError && (
        <div className="absolute inset-0 bg-[#070e1e] flex flex-col items-center justify-center p-2 z-0">
          <img 
            src={VECTOR_LOGO} 
            alt="Loading Placeholder" 
            className="w-8 h-8 opacity-20 filter grayscale"
            loading="eager"
          />
          {showLoader && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/25">
              <Loader2 className="text-cyan-400 animate-spin" size={16} />
            </div>
          )}
        </div>
      )}

      {/* Main Image — no key={currentSrc} so DOM element is never torn down/recreated */}
      {!hasError ? (
        <img
          ref={imgRef}
          src={currentSrc}
          alt={alt}
          loading={loading}
          onLoad={handleLoad}
          onError={handleError}
          decoding="async"
          className={`w-full h-full ${fitClass} transition-opacity duration-200 relative z-10 ${
            isLoading ? 'opacity-0' : 'opacity-100'
          } ${imgClassName}`}
        />
      ) : (
        /* Ultimate graceful offline/missing UI */
        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#0c1427] to-[#050914] text-neutral-400 p-3 text-center z-10 relative">
          <div className="w-9 h-9 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 mb-1">
            <Gamepad2 size={18} />
          </div>
          <span className="text-[9px] font-black uppercase tracking-wider text-neutral-300 line-clamp-1">
            {alt || 'SMART BATTLE'}
          </span>
        </div>
      )}
    </div>
  );
});

export default SafeImage;
