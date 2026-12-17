import { useState } from 'react';
import { useRecordPhoto } from '../../hooks/useRecordPhoto';

function getPoster(data) {
  const path = data.tmdbPosterPath || data.title?.posterPath;
  return data.tmdbPosterUrl || data.title?.posterUrl || data.title?.poster ||
    (typeof path === 'string' && path.startsWith('/') ? 'https://image.tmdb.org/t/p/w342' + path : '');
}

export function getRecordImages(record) {
  const data = record.data || {};
  const images = [];
  function add(path, url) {
    if (!path && !url) return;
    if (images.some(item => (path && item.path === path) || (url && item.url === url))) return;
    images.push({ path, url });
  }
  add(data.photoPath, record.photoUrl);
  if (Array.isArray(data.photos)) {
    for (const photo of data.photos) add(photo?.path, photo?.signedUrl || photo?.url);
  }
  if (Array.isArray(record.photoUrls)) record.photoUrls.forEach(url => add(null, url));
  if (!images.length) add(null, getPoster(data));
  return images;
}

export function hasRecordImage(record) {
  return getRecordImages(record).length > 0;
}

export function StoredImage({ image, revision, alt, className = '', fallback }) {
  const [failed, setFailed] = useState([]);
  const { ref, url } = useRecordPhoto(image.path, revision);
  const source = ref ? url : image.url;
  const src = source === null || failed.includes(source) ? fallback : source;
  if (!src || failed.includes(src)) {
    const loading = Boolean(ref && source === undefined);
    return <span ref={ref} className={className + ' record-image-fallback'} role="img"
      aria-label={loading ? '사진 불러오는 중' : '이미지를 불러올 수 없음'}>사진</span>;
  }
  return <img ref={ref} className={className} src={src} alt={alt}
    loading="lazy" decoding="async" onError={() => setFailed(old => [...old, src])} />;
}

export default function RecordImagePreview({ record, large = false, image = getRecordImages(record)[0] }) {
  if (!image) return null;
  const video = record.category_id === 'video';
  const className = (large ? 'detail-photo' : 'record-photo') + (video ? ' is-poster' : '');
  return <StoredImage image={image} revision={record.updated_at} className={className}
    alt={video ? '작품 포스터' : '기록 사진'} fallback={video && image.path ? getPoster(record.data || {}) : ''} />;
}
