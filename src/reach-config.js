'use strict';
module.exports = {
  prefix: 'zovoMvnview',
  triesKey: 'zovoMvnview.proTrial',
  slot: '#protools',
  tools: [
    { id: 'auditBuild', title: 'Audit build dependencies and repos', command: 'zovoMvnview.auditBuild' },
    { id: 'diffBuilds', title: 'Compare two build files', command: 'zovoMvnview.diffBuilds' },
    { id: 'exportDepCsv', title: 'Export dependency inventory', command: 'zovoMvnview.exportDepCsv' },
  ],
};
