import { fileUrl } from '../api';
import type { FileInfo, Layout } from '../types';
import { Icon } from './ui';

/** Preview of a document: the first printable image, or a clear icon for PDFs and locked files. */
export function DocThumb({ files }: { files: FileInfo[]; layout?: Layout }) {
  const image = files.find((f) => f.mime.startsWith('image/') && !f.locked);
  if (image) {
    return (
      <div className="thumb">
        <img src={fileUrl(image.id)} alt="" loading="lazy" decoding="async" />
      </div>
    );
  }
  if (files.length === 0) return <div className="thumb"><Icon name="doc" size={30} /></div>;
  const locked = files.every((f) => f.locked);
  return (
    <div className="thumb">
      <Icon name={locked ? 'lock' : 'page'} size={30} />
    </div>
  );
}
