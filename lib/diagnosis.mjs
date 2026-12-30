import { spaceText } from './storage.mjs';

// Explain the current snapshot only. These hints never advance the request,
// appear in event payloads or trigger searches and notifications.
export function diagnosis(item, configs, sync, now = Date.now()) {
  const { stage, external, movieFile, episodes } = item;
  if (item.closed || ['ready','imported','file'].includes(stage)) return;
  const arr = item.media.type === 'tv' ? 'Sonarr' : 'Radarr';
  const hint = (source, title, detail, problem = false, at = sync[source]?.at) =>
    ({ source, title, detail, problem, at });
  const job = item.jobs[item.currentJobId];
  if (job?.spaceAlert) {
    const alert = job.spaceAlert;
    const title = { stopped:'Speicherplatz fehlt', failed:'Speicherfehler',
      suspected:'Speichermangel möglich', risk:'Speicher wird knapp' }[alert];
    const detail = alert === 'suspected' ? 'Die Ursache der Pause ist unbestätigt. Prüfe die Warnungen in SABnzbd.' :
      'Prüfe den freien Platz und die Mindestreserve für Download und Entpacken.';
    return hint(job.queueSource || arr,title,[spaceText(job.storage,true),detail].filter(Boolean).join('\n'),
      ['stopped','failed'].includes(alert),job.spaceCheckedAt || job.updated);
  }
  for (const source of stage === 'requested' ? ['Seerr'] : ['Seerr',arr]) {
    const config = configs.find(c => c.kind === source);
    if (!config?.enabled) return hint(source, config ? 'Quelle deaktiviert' : 'Quelle fehlt',
      `Aktiviere ${source} unter „Quellen“, um diesen Schritt zu verfolgen.`);
    const state = sync[source];
    if (state?.error) return hint(source, 'Abruf fehlgeschlagen',
      `Teste die Verbindung zu ${source} unter „Quellen“. Der letzte Stand kann veraltet sein.`, true);
    if (!state?.at) return hint(source, 'Erster Abruf steht aus', 'Der nächste Abgleich läuft automatisch.');
    if (now - state.at > 45000) return hint(source, 'Stand veraltet',
      'Der letzte Abruf liegt länger als 45 Sekunden zurück. Prüfe die Verbindung unter „Quellen“.');
  }
  if (stage === 'requested') return hint('Seerr', 'Freigabe steht aus',
    'Erst nach der Freigabe kann die Suche beginnen.');
  if (stage === 'approved' || stage === 'searching') {
    if (item.pendingRelease) return hint(arr, 'Eintrag in der Warteschlange',
      `${arr} meldet noch keine Download-ID. Prüfe den Eintrag unter „Aktivität“.`);
    if (!Number.isSafeInteger(external) || external < 1) return hint('Seerr', `Zuordnung zu ${arr} fehlt`,
      `Seerr liefert keine ${arr}-ID für diese Anfrage. Prüfe in ${arr}, ob der Titel angelegt wurde.`);
    const file = (title, detail, problem = false) => hint(arr, title, detail, problem, movieFile.at);
    if (movieFile?.state === 'mismatch') return file('Film-IDs stimmen nicht überein',
      'Vergleiche die TMDB-ID des Films in Seerr und Radarr.', true);
    if (movieFile?.state === 'notFound') return file('Film nicht gefunden',
      'Radarr findet den verknüpften Film nicht. Prüfe die Zuordnung in Seerr.', true);
    if (movieFile?.state === 'unreachable') return file('Filmdaten nicht abrufbar',
      'Prüfe die Radarr-Verbindung unter „Quellen“. Der Dateistatus ist unbekannt.', true);
    if (item.searchState === 'queued') return hint(arr, 'Suche vorgemerkt',
      `Der Suchauftrag wartet in der Warteschlange von ${arr}.`);
    if (item.searchState === 'started') return hint(arr, 'Suche läuft',
      'Der Suchauftrag läuft. Ein Download wurde noch nicht gemeldet.');
    if (['failed','aborted','cancelled'].includes(item.searchState)) return hint(arr,
      item.searchState === 'failed' ? 'Letzte Suche fehlgeschlagen' : 'Letzte Suche abgebrochen',
      `Prüfe in ${arr} das Protokoll des Suchauftrags unter „System“.`, true, item.lastSearch?.at);
    if (movieFile?.monitored === false) return file('Überwachung ausgeschaltet',
      'Radarr überwacht diesen Film nicht. Prüfe die Überwachung in den Filmeinstellungen.');
    if (episodes?.future && !episodes.aired && !episodes.undated) return hint(arr, 'Noch keine Folge erschienen',
      'Für die angefragten Staffeln liegen alle bekannten Sendetermine in der Zukunft.');
    const advice = `Prüfe in ${arr}, ob die interaktive Suche Treffer ablehnt.`;
    if (item.searchState === 'completed') return hint(arr, 'Letzte Suche beendet',
      `Kein Download zugeordnet. ${advice}`, false, item.lastSearch?.at);
    if (item.searchState === 'unknown') return hint(arr, 'Suchstatus unbekannt',
      `Die Suchaufträge von ${arr} sind nicht abrufbar. Ein Download ist bisher nicht zugeordnet.`);
    const evidence = movieFile?.state === 'missing' && movieFile.monitored ?
      'Der Film wird überwacht. ' : '';
    return hint(arr, stage === 'approved' ? 'Keine Suche erfasst' : 'Keine aktive Suche',
      `${evidence}Es ist kein Download zugeordnet. ${advice}`);
  }
  if (!job) return;
  const source = job.queueSource || arr;
  if (stage === 'failed') return hint(job.importFailed ? arr : source,
    job.importFailed ? 'Import fehlgeschlagen' : 'Download oder Import fehlgeschlagen',
    `Prüfe den Verlauf und die Warteschlange in ${arr}.`, true, job.updated);
  if (job.inQueue && job.paused) return hint(source, 'Download pausiert',
    `Prüfe in ${source}, ob die Warteschlange oder der einzelne Download pausiert ist.`);
  if (job.inQueue && job.queued) return hint(source, 'Download vorgemerkt',
    'Der Auftrag steht in der Warteschlange. Der Download läuft noch nicht.');
  if (stage === 'downloaded' || stage === 'importing') return hint(arr,
    stage === 'importing' ? 'Import läuft' : 'Import steht aus',
    `Der Download ist fertig. ${arr} hat den Import noch nicht bestätigt. Prüfe die Warteschlange unter „Aktivität“.`);
  if (stage === 'found' || (stage === 'downloading' && now - job.updated > 90000)) {
    if (sync.SABnzbd?.error) return hint('SABnzbd', 'Abruf fehlgeschlagen',
      'Teste die Verbindung zum Download-Client unter „Quellen“.', true);
    return hint(arr, 'Kein aktueller Fortschritt',
      `Prüfe die Warteschlange in ${arr} und den Verlauf im Download-Client.`);
  }
}
