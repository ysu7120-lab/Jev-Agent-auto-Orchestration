# JAO for Codex CLI

요청마다 메인 모델·effort 를 정하고, 위임이 필요한 요청에는 `spawn_agent` 지침을 붙입니다. 화면은 원래 Codex TUI 그대로입니다.

## 설치

```powershell
codex plugin marketplace add ysu7120-lab/Jev-Agent-auto-Orchestration
codex plugin add jao-codex@jao
```

그다음 `codex` 를 열고 `$jao-setup` 을 입력합니다. `jao-codex` 명령이 만들어집니다. TypeSafe API 키를 `~/.codex/jao/config.json` 의 `typesafeApiKey` 에 넣고(또는 환경 변수 `TYPESAFE_API_KEY`), 이후에는 `codex` 대신 `jao-codex` 를 실행합니다.

필요한 것: Node.js 22.18 이상(24.12 에서 확인), Git(마켓플레이스를 받는 데 Codex 가 사용), 로그인된 Codex CLI(0.175.0 에서 확인).

업데이트는 `codex plugin marketplace upgrade` 후 `codex plugin add jao-codex@jao`. 제거는 `$jao-setup` 에 "제거"를 요청한 뒤 `codex plugin remove jao-codex@jao`.

## 왜 명령이 따로 있나

Codex 플러그인(스킬·훅·MCP)은 모델을 바꿀 수 없습니다. `jao-codex` 는 루프백 프록시를 띄우고 `codex --remote` 를 연결해, TUI 와 `codex app-server` 사이의 `turn/start` 만 바꿉니다. 종료하면 함께 종료됩니다. Codex 설정 파일과 인증 정보는 건드리지 않고, 접속은 실행마다 새로 만드는 토큰으로 제한합니다.

## 설정 (`~/.codex/jao/config.json`)

| 키 | 기본값 |
|---|---|
| `typesafeApiKey` / `envFile` | 없음 (`envFile` 은 `TYPESAFE_API_KEY=` 가 있는 파일 경로) |
| `tiers` | `fast: gpt-6-luna`, `balanced: gpt-6.2-sol`, `deep: gpt-6.2-astra`, `apex: gpt-6.3-astra` |
| `mode` (`JAO_MODE`) | `active` (`shadow` 는 판단만 표시, `off`) |
| `locale` (`JAO_LOCALE`) | `ko` |
| `timeoutMs`, `classifySamples`, `contextWindow` | 2500, 3, 4 |
| `main` | 정책의 `main` 옵션 덮어쓰기 |
| `logFile` (`JAO_LOG`) | 없음. 메서드 이름과 결정만 기록하고 요청 본문은 남기지 않음 |

## 알아 둘 것

- 판정 코어는 Claude Code 플러그인과 같습니다(`core/` 는 `tools/sync_codex.mjs` 가 복사).
- 요청 본문과 직전 요청 일부가 TypeSafe API 로 전송됩니다.
- 모델 사다리에 없는 모델을 고르면 메인 모델은 바꾸지 않습니다.
- Codex 하위 에이전트는 역할 파일을 지정할 수 없어 역할은 지침 문장으로 전달합니다.
- `codex exec`, 데스크톱 앱, IDE 확장에는 적용되지 않습니다.
- `app-server` 는 Codex 의 실험적 기능이라 버전이 바뀌면 다시 확인해야 합니다.
- 비용 절감 효과는 Codex 에서 측정하지 않았습니다.
