import sharp from "sharp";
import https from "https";

/**
 * Lambda@Edge - Image Transform Handler
 * Runtime  : nodejs24.x
 * Trigger  : Origin Request
 *
 * Origin Request는 CloudFront가 오리진(S3)으로 요청을 보내기 직전에 실행됩니다.
 * Lambda가 S3에서 직접 이미지를 가져와 변환 후 CloudFront에 응답을 반환합니다.
 * 변환 결과는 CloudFront 캐시에 저장되어 동일 요청은 Lambda를 재실행하지 않습니다.
 *
 * Query string parameters:
 *   q  : quality (1-100, default: 80)
 *   w  : width in pixels
 *   h  : height in pixels
 *   f  : format (jpeg | png | webp | avif, default: original)
 */

const SUPPORTED_FORMATS = new Set(["jpeg", "jpg", "png", "webp", "avif"]);
const CONTENT_TYPE_MAP = {
  jpeg: "image/jpeg",
  jpg:  "image/jpeg",
  png:  "image/png",
  webp: "image/webp",
  avif: "image/avif",
};

// ─── 에러 코드 정의 ────────────────────────────────────────────────────────────
const ERROR_CODES = {
  INVALID_EVENT:         "ERR_001",
  S3_FETCH_FAILED:       "ERR_002",
  EMPTY_BODY:            "ERR_003",
  INVALID_PARAM_QUALITY: "ERR_004",
  INVALID_PARAM_WIDTH:   "ERR_005",
  INVALID_PARAM_HEIGHT:  "ERR_006",
  UNSUPPORTED_FORMAT:    "ERR_007",
  SHARP_TRANSFORM:       "ERR_008",
  OUTPUT_TOO_LARGE:      "ERR_009",
  UNKNOWN:               "ERR_999",
};

// ─── 구조화된 로그 헬퍼 ────────────────────────────────────────────────────────
function log(level, code, message, extra = {}) {
  const entry = { timestamp: new Date().toISOString(), level, code, message, ...extra };
  console[level === "ERROR" ? "error" : level === "WARN" ? "warn" : "log"](
    JSON.stringify(entry)
  );
}

// ─── 쿼리 파싱 ────────────────────────────────────────────────────────────────
function parseQueryString(querystring) {
  if (!querystring) return {};
  const params = {};
  for (const [key, value] of new URLSearchParams(querystring)) {
    params[key] = value;
  }
  return params;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

// ─── 파라미터 유효성 검사 ──────────────────────────────────────────────────────
function validateParams(params) {
  const errors = [];
  if (params.q !== undefined) {
    const q = parseInt(params.q, 10);
    if (isNaN(q) || q < 1 || q > 100)
      errors.push({ code: ERROR_CODES.INVALID_PARAM_QUALITY, field: "q", value: params.q });
  }
  if (params.w !== undefined) {
    const w = parseInt(params.w, 10);
    if (isNaN(w) || w < 1 || w > 5000)
      errors.push({ code: ERROR_CODES.INVALID_PARAM_WIDTH, field: "w", value: params.w });
  }
  if (params.h !== undefined) {
    const h = parseInt(params.h, 10);
    if (isNaN(h) || h < 1 || h > 5000)
      errors.push({ code: ERROR_CODES.INVALID_PARAM_HEIGHT, field: "h", value: params.h });
  }
  if (params.f !== undefined && !SUPPORTED_FORMATS.has(params.f.toLowerCase()))
    errors.push({ code: ERROR_CODES.UNSUPPORTED_FORMAT, field: "f", value: params.f });
  return errors;
}

// ─── S3에서 이미지 fetch (HTTPS) ──────────────────────────────────────────────
function fetchFromS3(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`S3 responded with status ${res.statusCode}`));
        res.resume();
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end",  () => resolve({ buffer: Buffer.concat(chunks), contentType: res.headers["content-type"] ?? "image/jpeg" }));
      res.on("error", reject);
    }).on("error", reject);
  });
}

// ─── 메인 핸들러 ──────────────────────────────────────────────────────────────
export const handler = async (event) => {
  let request, uri, querystring, requestId;

  try {
    request     = event.Records[0].cf.request;
    uri         = request.uri;
    querystring = request.querystring;
    requestId   = event.Records[0].cf.config?.requestId ?? "unknown";
  } catch (err) {
    log("ERROR", ERROR_CODES.INVALID_EVENT, "CloudFront 이벤트 구조 파싱 실패", {
      error: err.message, stack: err.stack,
    });
    return request;
  }

  // 이미지 파일이 아니면 그대로 오리진으로 통과
  const ext = uri.split(".").pop()?.toLowerCase();
  if (!SUPPORTED_FORMATS.has(ext)) {
    log("INFO", "SKIP_NOT_IMAGE", "이미지 파일이 아님, 오리진으로 통과", { requestId, uri, ext });
    return request;
  }

  const params = parseQueryString(querystring);
  const hasTransform = params.q || params.w || params.h || params.f;

  // 변환 파라미터 없으면 오리진으로 통과
  if (!hasTransform) {
    log("INFO", "SKIP_NO_PARAMS", "변환 파라미터 없음, 오리진으로 통과", { requestId, uri });
    return request;
  }

  // 파라미터 유효성 검사
  const validationErrors = validateParams(params);
  if (validationErrors.length > 0) {
    for (const ve of validationErrors) {
      log("WARN", ve.code, `파라미터 유효성 검사 실패: ${ve.field}=${ve.value}`, {
        requestId, uri, field: ve.field, value: ve.value,
      });
    }
    return request;
  }

  // 파라미터 파싱
  const quality = params.q ? clamp(parseInt(params.q, 10), 1, 100) : 80;
  const width   = params.w ? clamp(parseInt(params.w, 10), 1, 5000) : null;
  const height  = params.h ? clamp(parseInt(params.h, 10), 1, 5000) : null;
  const format  = params.f ? params.f.toLowerCase() : null;

  const originalFormat = SUPPORTED_FORMATS.has(ext) ? ext : "jpeg";
  const targetFormat   = format ?? originalFormat;

  // S3 오리진 도메인 추출 (CloudFront가 전달한 Host 헤더 또는 domainName)
  const originDomain = request.origin?.s3?.domainName
    ?? request.headers?.host?.[0]?.value
    ?? null;

  if (!originDomain) {
    log("ERROR", ERROR_CODES.S3_FETCH_FAILED, "오리진 도메인을 확인할 수 없음", { requestId, uri });
    return request;
  }

  const s3Url = `https://${originDomain}${uri}`;

  log("INFO", "TRANSFORM_START", "이미지 변환 시작", {
    requestId, uri, s3Url,
    params: { quality, width, height, targetFormat },
  });

  try {
    // S3에서 원본 이미지 fetch
    const { buffer: imageBuffer } = await fetchFromS3(s3Url);

    if (!imageBuffer || imageBuffer.length === 0) {
      log("WARN", ERROR_CODES.EMPTY_BODY, "S3 응답 바디가 비어있음", { requestId, uri });
      return request;
    }

    // sharp 변환
    let transformer = sharp(imageBuffer);

    if (width || height) {
      transformer = transformer.resize({
        width:              width  ?? undefined,
        height:             height ?? undefined,
        fit:                "inside",
        withoutEnlargement: true,
      });
    }

    switch (targetFormat) {
      case "jpeg":
      case "jpg":
        transformer = transformer.jpeg({ quality, mozjpeg: true });
        break;
      case "png":
        transformer = transformer.png({ compressionLevel: Math.round((100 - quality) / 11) });
        break;
      case "webp":
        transformer = transformer.webp({ quality });
        break;
      case "avif":
        transformer = transformer.avif({ quality });
        break;
      default:
        transformer = transformer.jpeg({ quality, mozjpeg: true });
    }

    const outputBuffer = await transformer.toBuffer();

    // Lambda@Edge 응답 바디 최대 1MB
    if (outputBuffer.length > 1_048_576) {
      log("WARN", ERROR_CODES.OUTPUT_TOO_LARGE, "변환 결과가 1MB 초과, 오리진으로 통과", {
        requestId, uri, outputBytes: outputBuffer.length,
      });
      return request;
    }

    log("INFO", "TRANSFORM_SUCCESS", "이미지 변환 성공", {
      requestId, uri,
      inputBytes:  imageBuffer.length,
      outputBytes: outputBuffer.length,
      targetFormat,
    });

    // CloudFront에 직접 응답 반환 (오리진 요청 차단)
    return {
      status:       "200",
      statusDescription: "OK",
      headers: {
        "content-type": [
          { key: "Content-Type", value: CONTENT_TYPE_MAP[targetFormat] ?? "image/jpeg" },
        ],
        "cache-control": [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
      bodyEncoding: "base64",
      body:         outputBuffer.toString("base64"),
    };

  } catch (err) {
    log("ERROR", ERROR_CODES.SHARP_TRANSFORM, "이미지 처리 중 오류 발생", {
      requestId, uri,
      params:       { quality, width, height, targetFormat },
      errorCode:    err.code    ?? null,
      errorMessage: err.message ?? null,
      stack:        err.stack   ?? null,
    });
    // 오류 시 오리진으로 그냥 통과
    return request;
  }
};
