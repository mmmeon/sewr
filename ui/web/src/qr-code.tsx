// A QR code as SVG: a path of numbers and fixed colours, nothing of the
// text it holds.

import { qrSvgPath, t } from '@sewr/core';

export function QrCode({ matrix, label = t('sewr.web.qr-code.label', 'QR code of the text') }: { matrix: boolean[][]; label?: string }) {
	const size = matrix.length + 8;
	return (
		<svg class="proto-qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shape-rendering="crispEdges">
			<rect width={size} height={size} fill="#fff" />
			<path d={qrSvgPath(matrix)} fill="#000" />
		</svg>
	);
}
