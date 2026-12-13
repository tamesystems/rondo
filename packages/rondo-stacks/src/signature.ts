// Pure TypeScript freehand signature rasterizer & valid PNG (`image/png`) encoder.
// Delegated to `@tamesystems/floor-io/signature` for cross-platform reuse across Web, Node, and React Native.

export {
  encodeSignatureRasterPng,
  type EncodedSignaturePng,
  type SignaturePoint,
  type SignatureStroke,
} from '@tamesystems/floor-io/signature'
