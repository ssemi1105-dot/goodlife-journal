import { useEffect, useRef, useState } from 'react';
import { StoredImage } from './RecordImagePreview';

const MAX_PHOTOS = 3;
const TARGET_BYTES = 300 * 1024;
const FALLBACK_BYTES = 500 * 1024;
const MAX_EDGE = 1280;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('사진을 열 수 없습니다.'));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality);
  });
}

async function compressImage(file) {
  const image = await loadImage(file);
  const ratio = Math.min(1, MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * ratio));
  const height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0, width, height);

  let blob = null;
  for (const quality of [0.82, 0.72, 0.62, 0.52]) {
    blob = await canvasToBlob(canvas, quality);
    if (blob && blob.size <= TARGET_BYTES) break;
  }
  if (!blob) throw new Error('이미지 압축에 실패했습니다.');

  const compressedFile = new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' });
  return {
    file: compressedFile,
    width,
    height,
    size: compressedFile.size,
    type: 'image/jpeg',
    tooLarge: compressedFile.size > FALLBACK_BYTES,
  };
}

function PhotoPreview({ photo }) {
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!photo.file) return;
    const url = URL.createObjectURL(photo.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo.file]);
  if (photo.file) return <img src={preview} alt="" />;
  return <StoredImage image={{ path: photo.path, url: photo.url || photo.signedUrl }} alt="첨부 사진" />;
}

export default function PhotoUploader({ value, onChange, onBusyChange }) {
  const photos = Array.isArray(value) ? value : [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const batch = useRef(null);

  useEffect(() => () => { batch.current = null; }, []);

  async function selectFiles(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || batch.current) return;
    if (files.length > MAX_PHOTOS - photos.length) {
      setError(`사진은 최대 ${MAX_PHOTOS}장까지 첨부할 수 있습니다. 사진을 다시 선택해주세요.`);
      return;
    }
    batch.current = files;
    setError('');
    setBusy(true);
    onBusyChange?.(true);
    try {
      const compressed = [];
      for (const file of files) {
        compressed.push(await compressImage(file));
        if (batch.current !== files) return;
      }
      onChange([...photos, ...compressed]);
    } catch {
      if (batch.current === files) setError('사진을 처리하지 못해 이번에 선택한 사진은 추가하지 않았습니다. 다른 사진을 선택해주세요.');
    } finally {
      if (batch.current === files) {
        batch.current = null;
        onBusyChange?.(false);
        setBusy(false);
      }
    }
  }

  function remove(index) {
    if (batch.current) return;
    setError('');
    onChange(photos.filter((_, itemIndex) => itemIndex !== index));
  }

  return (
    <div className="photo-uploader">
      <div className="photo-preview-grid">
        {photos.map((photo, index) => (
          <div key={photo.path || index}>
            <PhotoPreview photo={photo} />
            <button type="button" disabled={busy} aria-label={`사진 ${index + 1} 삭제`} onClick={() => remove(index)}>×</button>
            {photo.size && <small>{Math.round(photo.size / 1024)}KB</small>}
          </div>
        ))}
      </div>
      <label className="photo-add-button">
        <span>{busy ? '압축 중' : photos.length >= MAX_PHOTOS ? '사진 3/3' : '사진'}</span>
        {!busy && photos.length < MAX_PHOTOS && <small>추가</small>}
        <input type="file" accept="image/*" multiple disabled={busy || photos.length >= MAX_PHOTOS} onChange={selectFiles} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <p className="input-hint">사진은 업로드 전 약 300KB 수준으로 압축됩니다.</p>
    </div>
  );
}
