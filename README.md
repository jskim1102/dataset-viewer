# dataset-viewer

![도형 이미지의 바운딩 박스, 클래스 목록, 썸네일을 보여 주는 검수 화면](docs/screenshot.png)

# 설치 · 실행 (setup 스크립트)

```bash
git clone https://github.com/jskim1102/dataset-viewer
cd dataset-viewer
```

| 운영체제 | 실행 |
|---|---|
| Linux · macOS | `./setup.sh` |
| Windows | `setup.cmd` 더블클릭 |

접속 : `http://localhost:<FRONTEND_PORT>`

* 폴더·파일·ZIP으로 YOLO, COCO, VOC 데이터셋 가져오기.
* 썸네일과 train·val·test 묶음으로 이미지를 탐색하며 바운딩 박스와 클래스 검수.
* 박스 추가·이동·크기 변경·삭제 시 자동 저장.
* 원본 이미지와 검수한 라벨을 YOLO ZIP으로 내보내기.

# 환경변수 (.env)

* 설치 시 setup이 `.env.example`을 바탕으로 `.env`를 만들고 빈 포트와 DB 비밀번호를 자동 입력.
* 설정을 바꾼 뒤에는 setup 재실행.
* `ALLOWED_IMAGE_EXTS`는 웹 화면 이미지에 포함되므로 변경 시 재빌드 필요.
* `.env`에는 DB 비밀번호가 있으므로 공유 금지.

| 변수 | 값 | 설명 |
|---|---|---|
| `FRONTEND_PORT` | 자동 | 웹 화면 포트 (브라우저 접속 주소) |
| `BACKEND_PORT` | 자동 | API 직접 접속 포트 |
| `POSTGRES_PASS` | 자동 | 이 설치의 PostgreSQL 비밀번호 |
| `POSTGRES_USER` | 선택 | 최초 DB 사용자, 기본값 `dataset_viewer` |
| `POSTGRES_DB` | 선택 | 최초 DB 이름, 기본값 `dataset_viewer` |
| `CORS_ORIGINS` | 선택 | 다른 웹 앱에 허용할 출처 목록, 쉼표로 구분 |
| `MAX_ZIP_BYTES` | 선택 | 업로드 크기 상한, 기본 20 GiB |
| `MAX_EXTRACTED_BYTES` | 선택 | 압축 해제 후 크기 상한, 기본 100 GiB |
| `MAX_FILE_COUNT` | 선택 | 업로드 파일 수 상한, 기본 200,000개 |
| `MAX_COMPRESSION_RATIO` | 선택 | 압축 해제 배율 상한, 기본 100배 |
| `DISK_HEADROOM_FACTOR` | 선택 | 필요한 여유 공간, 기본 예상 해제 크기의 1.2배 |
| `ALLOWED_IMAGE_EXTS` | 선택 | 허용할 이미지 확장자 목록, 쉼표로 구분 |

# 포트 · 방화벽

* 실제 포트 번호는 `.env`에서 `grep _PORT .env`로 확인.

| 서비스 | 호스트 포트 | 외부 접근 범위 |
|---|---|---|
| 웹 화면 · API 프록시 | `<FRONTEND_PORT>/tcp` | 검수할 기기 또는 인증 프록시 |
| API 직접 연결 | `<BACKEND_PORT>/tcp` | 직접 연동하는 서버로 제한 |
| PostgreSQL | 호스트 미게시 | Compose 내부망 |

* 사내망 접속 예시 — 검수용 PC에서 `http://<배포 PC의 사내 IP>:<FRONTEND_PORT>`로 접속.
* Linux UFW 예시 — 꺾쇠 부분을 검수용 PC의 IP와 실제 웹 화면 포트 번호로 교체.

```bash
sudo ufw allow from <검수용_PC_IP> to any port <FRONTEND_PORT> proto tcp
```

* Docker 게시 포트의 접근 제한은 상위 방화벽 또는 Docker의 패킷 전달 규칙에도 적용.

# 주의

* 사용자 인증 기능이 없어 웹 화면이나 API에 접근할 수 있는 사람은 데이터셋 편집·삭제 가능.
* 외부 공개 시 인증 프록시를 거치도록 두 게시 포트의 접근 경로 제한.
* 원본·파생 이미지·썸네일·내보낸 ZIP을 보관할 디스크 공간 필요.
* 대량 업로드 전에 `.env`의 크기·파일 수·압축 배율 상한과 디스크 여유 공간 확인.
* 첫 실행 후 `.env`의 `POSTGRES_PASS`만 바꾸면 기존 DB 볼륨의 비밀번호와 달라져 접속 실패.
