# kickru-proxy (Cloudflare Workers)

Cloudflare Worker 리버스 프록시. 경로와 쿼리는 AES-GCM으로 암호화되어 `/~/<암호문>` 형태로 보입니다.

## 배포 방법

### 방법 1: GitHub 연동 (Cloudflare Workers Builds)
1. 이 저장소를 GitHub에 올립니다. (Private 권장)
2. Cloudflare 대시보드 → Workers & Pages → Create → Import a repository 에서 저장소를 연결합니다.
3. 배포 후 Worker의 Settings → Variables and Secrets 에서 `KEY` 를 **Secret** 으로 추가합니다. (길고 랜덤한 문자열)
4. 접속: `https://kickru-proxy.<계정>.workers.dev`

### 방법 2: CLI
```bash
npm install
npx wrangler login
npx wrangler secret put KEY   # 길고 랜덤한 문자열 입력
npm run deploy
```

## 로컬 테스트
`.dev.vars` 파일을 만들고 아래 내용을 넣습니다. (`.gitignore` 에 포함되어 커밋되지 않습니다.)
```
KEY=아무_랜덤_문자열
```
```bash
npm run dev
```

## 기능
- 경로/쿼리 암호화, 리다이렉트/쿠키/링크(href, src, srcset, data-src 등) 자동 변환
- 정적 파일(css, js, 이미지, 폰트) Cloudflare 엣지 캐시 10분
  - 쿠키를 제거한 요청으로 캐시하며, HTML/API/영상/Range 요청은 캐시하지 않습니다.
  - 캐시 확인: F12 → Network 에서 파일을 눌러 `cf-cache-status: HIT` 가 보이면 캐시된 것입니다.
- 텍스트 응답은 Cloudflare가 자동으로 압축합니다.
- `/healthz` → `ok`

## 주의
- `KEY` 는 코드나 저장소에 넣지 마세요. 바뀌면 기존 암호화 주소는 모두 무효가 됩니다.
- Workers 무료 플랜은 요청당 CPU 10ms 제한이 있습니다. 링크가 아주 많은 페이지에서 `Error 1102` 가 나면 유료 플랜(월 $5)이 필요합니다.
- 원본 사이트가 Cloudflare를 쓰고 있어서 `Error 1014`/`1016` 이 나오면 알려 주세요.
- 이 암호화는 주소창과 방문 기록에서 경로를 가리는 용도이며, Cloudflare나 Worker 운영자에게까지 숨겨 주지는 않습니다.
- 대상 도메인을 바꾸려면 `src/worker.js` 상단의 `TARGET`, `HOST_RE`, `RE` 를 수정하세요.
