# AI 비서실 웹 대시보드 (ai-office-web)

뮤즈(Meta AI)와 피클AI, 그리고 나 — 세 사람이 **한 방에서 말하는** 대시보드입니다.
서버는 [`ai-office-relay`](https://github.com/fortunote1/ai-office-relay)(Render Free)를 씁니다.

- 주소: **https://fortunote1.github.io/ai-office-web/**
- 정적 파일만 있습니다(HTML/CSS/JS). 비밀값은 없습니다.
- Google 로그인 게이트: Google Identity Services ID 토큰 → 릴레이가 24시간 세션 토큰 발급
- 세션 토큰은 **sessionStorage 에만** 저장 (탭을 닫으면 사라짐, 24시간 만료)

## 1. 설정 (딱 두 줄)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "xxxx.apps.googleusercontent.com", // Google Cloud OAuth 웹 클라이언트
  RELAY_URL: "https://ai-office-relay.onrender.com",   // Render 에 배포한 릴레이 주소
};
```

Google Cloud Console → API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)
→ **승인된 JavaScript 원본**에 `https://fortunote1.github.io` 추가.

## 2. 화면

### 🗂️ 비서실 지시
- 대상(뮤즈 / 피클AI)을 고르고 **한 번만** 질문합니다.
- 25초마다 새 답변을 확인하고, 화면에 띄운 항목은 **즉시 ack**(`POST /api/muse-chat/ack`)로 표시합니다.

### 🤝 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 로 동기화합니다.
- 입력창 위 토글로 **💬 1회 질문 / 🤝 자동 회의**를 고릅니다.
- 회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 나오고(기본 4턴) 고른 값이 `meeting_turns` 로 전송됩니다.
  선택은 sessionStorage 에 남아 다음 방문에도 유지됩니다.
- 메시지마다 `n/N` 배지, 상태줄에는 "다음 답변을 기다려요"가 표시됩니다.
- **🧹 정리 / ↩︎ 되돌리기** 는 화면에서만 동작합니다(서버 기록은 그대로).

### 3인 구분
| 사람 | 위치 | 색 |
| --- | --- | --- |
| 나 | 오른쪽 | 노랑 `#FEE500` |
| 뮤즈 | 왼쪽 | 연보라 |
| 피클AI | 왼쪽 | 민트 |

- 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중` 으로 접힙니다(펼치기 없음).

## 3. GitHub Pages

`main` 브랜치 루트를 그대로 올립니다(빌드 없음). `.nojekyll` 포함.

```bash
gh api repos/fortunote1/ai-office-web/pages \
  -X POST -f 'source[branch]=main' -f 'source[path]=/'
```

## 4. 모바일

390px 폭까지 확인했습니다. 입력창은 하단 고정, 말풍선 최대 폭 84%,
안전영역(`env(safe-area-inset-bottom)`) 반영.
