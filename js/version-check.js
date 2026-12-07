// 화면 위 알림 띠를 무엇으로 띄울지 판단 (app.js 가 사용, 테스트 가능하도록 분리)
//   latest      : version.json (지금 사이트에 올라가 있는 버전), 못 읽었으면 null
//   appVersion  : 열려 있는 화면의 코드 버전        schemaVersion : 이 코드가 기대하는 DB 버전
//   dbVersion   : DB 가 알려 준 버전 (이전 DB 는 0)  demo : 체험 모드 (DB 를 스스로 갱신하므로 DB 알림 없음)
// 반환: 'site-old' (새 버전으로 새로고침) | 'db-old' (schema.sql 다시 실행) | 'ok'
export function versionState({ latest, appVersion, schemaVersion, dbVersion, demo }) {
  // 화면이 예전 코드면 DB 버전 비교가 의미 없으므로 새로고침을 먼저 안내
  if (latest ? latest.app !== appVersion : (!demo && dbVersion > schemaVersion)) return 'site-old';
  if (!demo && dbVersion < schemaVersion) return 'db-old';
  return 'ok';
}
