# 메모리 정리 · Memory Cleaner for Orca

Orca 하단 바에 메모리 사용량을 보여 주고, 메모리를 잡아먹는 것들을 골라서 정리하는 플러그인입니다. macOS와 Windows에서 동작합니다.

Claude Code 세션을 여러 탭에 며칠씩 열어 두면, 끝난 세션이 남긴 프로세스(브라우저 자동화, MCP 서버 등)와 오래된 세션·언어 서버가 메모리를 계속 잡고 있습니다. 이 플러그인은 그런 것들을 찾아서 보여 줍니다.

## 기능

- **하단 바**: `메모리 NN%`를 15초마다 갱신합니다. 맥은 스왑, 윈도우는 페이지 파일이 1GB를 넘으면 같이 보여 줍니다.
- **하단 바 클릭**: 부모 세션이 이미 끝났는데 남아 있는 잔여 프로세스만 바로 정리하고, 오른쪽 `메모리` 패널을 엽니다.
- **메모리 패널**: 정리 후보를 체크해서 끕니다. 버튼을 두 번 눌러야 실행됩니다.
  - 남은 프로세스 · 언어 서버(jdtls, tsserver 등, 필요하면 다시 뜸)
  - Claude Code 세션 (작업 중인 세션은 표시하고 일괄 선택에서 뺌, 3일 넘게 대기 중인 세션만 기본 선택)
  - 400MB 넘게 쓰는 앱 (정상 종료 요청이라 저장 안 한 내용은 앱이 물어봄)

Claude 세션을 꺼도 대화는 남습니다. 그 폴더에서 `claude --resume`으로 이어서 할 수 있습니다.

## 안전장치

- 아무것도 자동으로 끄지 않습니다. 하단 바 클릭은 "부모가 끝난 잔여 프로세스"만 정리합니다.
- 끄기 직전에 프로세스가 목록을 만들 때와 같은 프로그램인지 다시 확인합니다(그사이 번호가 재사용됐을 수 있어서).
- Orca, 파인더/탐색기, 터미널, 보안·VPN·원격 접속 프로그램, Orca 봇과 Orca 채팅이 띄운 세션은 후보에 올리지 않습니다.
- 외부로 아무것도 보내지 않습니다. 필요한 권한이 없습니다.

## 설치

Orca 플러그인 목록에서 `메모리 정리`를 검색하거나:

```
orca plugin install sooyounpark.mem-gauge
```

## English

Shows memory usage in Orca's status bar (plus swap on macOS / page file on Windows). Clicking it cleans up processes left behind by finished Claude sessions and opens a panel where you can pick idle Claude Code sessions, language servers and heavy apps to close. Nothing is closed automatically except orphaned leftovers, and every process is re-checked right before it is stopped. No network access, no extra permissions.

## License

MIT
