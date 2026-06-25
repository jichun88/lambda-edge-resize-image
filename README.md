# Lambda@Edge Image Transform (Node.js 24 + Sharp)

CloudFront **Origin Request** 트리거에서 동작하는 이미지 변환 Lambda@Edge 함수입니다.
쿼리 파라미터로 리사이즈, 품질 조정, 포맷 변환을 지원합니다.

---

## 아키텍처

```
  Browser
    │
    │  GET /img.jpg?w=800&f=webp
    ▼
┌─────────────────────────────────────────────────────────┐
│                 CloudFront Edge Location                 │
│                                                          │
│   ┌──────────────┐   캐시 HIT    ┌──────────────────┐   │
│   │  CloudFront  │──────────────▶│   캐시 응답 반환  │   │
│   │    Cache     │               └──────────────────┘   │
│   └──────┬───────┘                                       │
│          │ 캐시 MISS                                     │
│          ▼                                               │
│   ┌──────────────────────────────────────────────────┐  │
│   │  ✅ Origin Request  ← Lambda@Edge 연결 위치       │  │
│   │                                                  │  │
│   │  1. S3에서 원본 이미지 직접 fetch (HTTPS)         │  │
│   │  2. sharp로 변환 (리사이즈 / 품질 / 포맷)         │  │
│   │  3. 변환된 이미지를 CloudFront에 직접 응답        │  │
│   │  4. 결과가 CloudFront 캐시에 저장됨 ✅            │  │
│   └──────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
    │ (변환 파라미터 없거나 오류 시 S3로 그냥 통과)
    ▼
┌──────────┐
│    S3    │  퍼블릭 읽기 허용 필요
└──────────┘
```

### 트리거 방식 비교

| 트리거 | S3 바디 수신 | 변환 가능 | 결과 캐싱 | 비고 |
|---|:---:|:---:|:---:|---|
| Origin Request | ✅ 직접 fetch | ✅ | ✅ | **현재 방식** |
| Origin Response | ❌ 바디 미전달 | ❌ | ✅ | Lambda@Edge 제약 |
| Viewer Response | ✅ | ✅ | ❌ | 매 요청마다 Lambda 실행 |

> Origin Response는 CloudFront가 S3 응답 바디를 Lambda에 전달하지 않는 제약이 있습니다.
> 따라서 Lambda가 S3에서 직접 이미지를 가져오는 **Origin Request** 방식을 사용합니다.

---

## S3 버킷 설정 (필수)

Lambda가 S3에서 직접 이미지를 HTTPS로 fetch하므로 **S3 버킷이 퍼블릭 읽기**를 허용해야 합니다.

### 1. 퍼블릭 액세스 차단 해제

```
S3 콘솔 → 버킷 → 권한 탭 → 퍼블릭 액세스 차단
→ 모든 항목 체크 해제 → 저장
```

### 2. 버킷 정책 추가

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadGetObject",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::YOUR-BUCKET-NAME/*"
    }
  ]
}
```

`YOUR-BUCKET-NAME`을 실제 버킷명으로 교체하세요.

> S3를 퍼블릭으로 열지 않으려면 Lambda 실행 역할에 `s3:GetObject` 권한을 부여하고
> AWS SDK로 직접 GetObject하는 방식으로 변경해야 합니다.

---

## 쿼리 파라미터

| 파라미터 | 설명 | 예시 | 기본값 |
|---------|------|------|-------|
| `w` | 너비 (px) | `w=800` | 원본 |
| `h` | 높이 (px) | `h=600` | 원본 |
| `q` | 품질 (1~100) | `q=75` | 80 |
| `f` | 포맷 | `f=webp` | 원본 포맷 |

지원 포맷: `jpeg`, `png`, `webp`, `avif`

### 사용 예시

```
# 너비 800px로 리사이즈 + webp 변환 + 품질 75
https://example.com/images/photo.jpg?w=800&f=webp&q=75

# 300x300 썸네일 + jpeg 품질 60
https://example.com/images/photo.png?w=300&h=300&q=60

# 포맷만 avif로 변환
https://example.com/images/photo.jpg?f=avif
```

---

## 빌드 및 패키징

sharp는 네이티브 바이너리를 사용하므로 **Lambda 실행 환경(linux/x64)** 용으로 빌드해야 합니다.

### Windows (PowerShell)

```powershell
cd lambda-edge-sharp
.\build.ps1
```

### Windows (Git Bash) / Linux / macOS

```bash
cd lambda-edge-sharp
chmod +x build.sh
./build.sh
```

빌드 완료 후 아래 두 항목이 ✅ 출력되어야 정상입니다:
```
✅ @img/sharp-linux-x64 확인
✅ @img/sharp-libvips-linux-x64 확인
```

빌드 결과물: `lambda-edge-sharp.zip`

---

## Lambda 배포 설정

| 항목 | 값 |
|------|----|
| 런타임 | Node.js 24.x |
| 핸들러 | `index.handler` |
| 메모리 | 512MB 이상 권장 |
| 타임아웃 | 30초 |
| 배포 리전 | **us-east-1 (필수)** |

> Lambda@Edge 함수는 반드시 **us-east-1** 리전에서 생성해야 합니다.

### IAM 역할 설정

**신뢰 정책** (`resize_role.json`):
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Service": ["edgelambda.amazonaws.com", "lambda.amazonaws.com"]
    },
    "Action": "sts:AssumeRole"
  }]
}
```

**권한 정책** (`resize_policy.json`):
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "iam:CreateServiceLinkedRole",
      "lambda:GetFunction",
      "lambda:EnableReplication",
      "cloudfront:UpdateDistribution",
      "s3:GetObject",
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "logs:DescribeLogStreams"
    ],
    "Resource": "*"
  }]
}
```

---

## CloudFront 연결

1. Lambda 함수를 `us-east-1`에 배포합니다.
2. **새 버전 게시** (`$LATEST` 사용 불가)
3. CloudFront 배포 → 동작(Behavior) → **원본 요청(Origin Request)** 트리거에 연결합니다.
4. 캐시 키에 쿼리 파라미터(`w`, `h`, `q`, `f`)를 포함하도록 **캐시 정책**을 설정합니다.

### 캐시 정책 설정 (콘솔)

```
CloudFront → 동작(Behaviors) → 편집
→ 캐시 키 및 원본 요청: Legacy cache settings
→ 쿼리 문자열: 지정된 쿼리 문자열 포함
→ 허용 목록: w, h, q, f 추가
```

### 캐시 무효화 (변경사항 반영 시)

새 버전 배포 후 기존 캐시를 제거해야 변경사항이 즉시 적용됩니다:

```
CloudFront → 무효화(Invalidations) 탭 → 무효화 생성
경로: /*
```

---

## Lambda 테스트

Lambda 콘솔 **테스트 탭**에서 아래 이벤트 JSON으로 동작을 확인합니다.
Origin Request 방식이므로 `request` 객체만 있으면 됩니다.

### 기본 테스트 (너비 리사이즈)

```json
{
  "Records": [{
    "cf": {
      "config": { "requestId": "test-001" },
      "request": {
        "uri": "/1.jpg",
        "querystring": "w=100",
        "headers": {
          "host": [{ "key": "Host", "value": "your-bucket.s3.ap-northeast-2.amazonaws.com" }]
        },
        "origin": {
          "s3": {
            "domainName": "your-bucket.s3.ap-northeast-2.amazonaws.com"
          }
        }
      }
    }
  }]
}
```

> `domainName`을 실제 S3 버킷 도메인으로 교체하세요.

### 포맷 변환 테스트

```json
{
  "Records": [{
    "cf": {
      "config": { "requestId": "test-002" },
      "request": {
        "uri": "/photo.jpg",
        "querystring": "f=webp&q=75",
        "headers": {
          "host": [{ "key": "Host", "value": "your-bucket.s3.ap-northeast-2.amazonaws.com" }]
        },
        "origin": {
          "s3": {
            "domainName": "your-bucket.s3.ap-northeast-2.amazonaws.com"
          }
        }
      }
    }
  }]
}
```

### 테스트 결과 확인 포인트

| 확인 항목 | 정상 | 비정상 |
|---|---|---|
| 함수 오류 | 없음 | `errorType`, `errorMessage` 출력 |
| CloudWatch 로그 | `TRANSFORM_SUCCESS` | `EMPTY_BODY`, `S3_FETCH_FAILED` |
| 응답 `status` | `"200"` | 없음 또는 오류 |
| 응답 `content-type` | 변환 포맷 MIME | 원본 그대로 |

---

## CloudWatch 로그

Lambda@Edge 로그는 **요청이 처리된 엣지 리전**에 생성됩니다. 한국 접속 시 주로 아래 리전에서 확인합니다:

| 리전 | 위치 |
|---|---|
| `ap-northeast-1` | 도쿄 |
| `ap-northeast-3` | 오사카 |

```
CloudWatch → 로그 그룹: /aws/lambda/us-east-1.함수명
```

### Logs Insights 쿼리 예시

```
# 에러 코드별 집계
fields code, message, uri
| filter level = "ERROR" or level = "WARN"
| stats count() by code

# 변환 성공 현황
fields uri, params.targetFormat, inputBytes, outputBytes
| filter code = "TRANSFORM_SUCCESS"
```

---

## 주의사항

- Lambda@Edge 응답 바디 최대 크기는 **1MB**입니다. 초과 시 원본 S3 요청으로 통과합니다.
- sharp 네이티브 바이너리는 **linux/x64** 빌드여야 합니다. 빌드 스크립트가 자동으로 처리합니다.
- `w`/`h` 모두 지정 시 `fit: inside` 모드로 비율을 유지하며 지정 크기 안에 맞춥니다.
- 원본보다 크게 확대(`withoutEnlargement: true`)하지 않습니다.
- 변환 파라미터(`w`, `h`, `q`, `f`) 없는 요청은 Lambda를 통과해 S3에서 원본을 그대로 반환합니다.
- S3가 퍼블릭이 아니면 Lambda의 HTTPS fetch가 403으로 실패합니다. 반드시 퍼블릭 읽기 설정을 확인하세요.
