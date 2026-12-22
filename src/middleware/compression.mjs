import { gzip } from 'node:zlib';

const COMPRESSIBLE_RE = /^(?:text\/|application\/(?:javascript|json|xml|manifest\+json))/i;
const MIN_BYTES = 1024;

export function createCompressionMiddleware() {
  return (req, res, next) => {
    const accept = String(req.headers['accept-encoding'] || '');
    if (req.method === 'HEAD' || !accept.includes('gzip')) {
      return next();
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const chunks = [];
    let decided = false;
    let skip = false;

    function shouldCompress() {
      if (res.headersSent) return false;
      if (res.getHeader('Content-Encoding')) return false;
      if (res.getHeader('Cache-Control') === 'no-transform') return false;
      const contentType = String(res.getHeader('Content-Type') || '');
      return COMPRESSIBLE_RE.test(contentType);
    }

    res.write = (chunk, encoding, cb) => {
      if (!decided) {
        decided = true;
        skip = !shouldCompress();
      }
      if (skip) return origWrite(chunk, encoding, cb);
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      if (typeof cb === 'function') cb();
      return true;
    };

    res.end = (chunk, encoding, cb) => {
      if (!decided) {
        decided = true;
        skip = !shouldCompress();
      }
      if (skip) return origEnd(chunk, encoding, cb);
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
      }
      const body = Buffer.concat(chunks);
      if (body.length < MIN_BYTES) {
        return origEnd(body, cb);
      }

      const vary = res.getHeader('Vary');
      if (!vary) {
        res.setHeader('Vary', 'Accept-Encoding');
      } else if (!String(vary).toLowerCase().includes('accept-encoding')) {
        res.setHeader('Vary', `${vary}, Accept-Encoding`);
      }

      gzip(body, (err, compressed) => {
        if (err || compressed.length >= body.length) {
          return origEnd(body, cb);
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(compressed.length));
        return origEnd(compressed, cb);
      });
      return res;
    };

    return next();
  };
}
