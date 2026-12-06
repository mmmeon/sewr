/** base64 of bytes, as the upload methods take a chunk's data */
export const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
