// What the Firmware and Packages pages, and a package page's upload block
// (views/plugin-upload.ts), say of an upload left from an earlier visit,
// and of one going (their own module: the first load doesn't need it).

import { sizeText } from '../format.ts';
import { type UploadState } from '../client.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// an upload from an earlier visit: whole, or how much of it came (Check
// waits for the rest, which can't come now: upload it again)
// (kind: an image, a package or a file)
export type UploadKind = 'image' | 'package' | 'file';
export const earlierText = (kind: UploadKind, u: UploadState) => (u.received === u.size
	? protect('state', t('sewr.core.views.earlier-upload.you_uploaded_earlier_is_still', '{kind, select, image {An image you uploaded earlier ({size}) is still on the router.} package {A package you uploaded earlier ({size}) is still on the router.} other {A file you uploaded earlier ({size}) is still on the router.}}', { kind, size: sizeText(u.size) }))
	: protect('state', t('sewr.core.views.earlier-upload.you_uploaded_earlier_is', '{kind, select, image {An image you uploaded earlier is still on the router, {received} of {size}, incomplete: it can\'t be checked. Upload it again, or remove it.} package {A package you uploaded earlier is still on the router, {received} of {size}, incomplete: it can\'t be checked. Upload it again, or remove it.} other {A file you uploaded earlier is still on the router, {received} of {size}, incomplete: it can\'t be checked. Upload it again, or remove it.}}', { kind, received: sizeText(u.received), size: sizeText(u.size) })));

// an upload going: how much of it has gone
export const uploadingText = (progress: number, size: number) => t('sewr.core.views.earlier-upload.uploading', 'Uploading… {percent}% ({sent})', { percent: Math.floor(progress * 100 / Math.max(1, size)), sent: sizeText(progress) });

// another session's upload on the router: an image (in RAM), a package
// or a file, and its size if said
export const otherText = (kind: UploadKind, size?: number) => (size === undefined
	? protect('warning', t('sewr.core.views.earlier-upload.another_session_has_on_the', '{kind, select, image {Another session has an image on the router; uploading one replaces it.} package {Another session has a package upload on the router; uploading one replaces it.} other {Another session has a file uploaded on the router; uploading one replaces it.}}', { kind }))
	: protect('warning', t('sewr.core.views.earlier-upload.another_session_has_size', '{kind, select, image {Another session has an image on the router ({size} in RAM); uploading one replaces it.} package {Another session has a package upload on the router ({size}); uploading one replaces it.} other {Another session has a file uploaded on the router ({size}); uploading one replaces it.}}', { kind, size: sizeText(size) })));

// an upload stopped by the user
export const UPLOAD_CANCELLED = () => protect('error', t('sewr.core.views.earlier-upload.upload_cancelled', 'Upload cancelled.'));
