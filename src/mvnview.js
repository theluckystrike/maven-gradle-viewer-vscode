'use strict';
// Offline parser, static findings analyzer, audit/diff Markdown builders and CSV exporter
// for pom.xml, build.gradle, build.gradle.kts and libs.versions.toml.
// Zero Maven/Gradle JVM execution, zero network calls.

const DYNAMIC_VER_RE = /(-SNAPSHOT|\+|latest\.release|latest\.integration|^LATEST$|^RELEASE$|^[\[(].*,.*[\])])$/i;
const PLACEHOLDER_RE = /^(\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|System\.getenv|providers\.|findProperty|project\.findProperty|env\.)/i;

function lineOfIndex(text, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function normalizeScope(rawScope) {
  const s = String(rawScope || '').trim().toLowerCase();
  if (!s || s === 'compile' || s === 'implementation' || s === 'api' || s === 'catalog') return 'compile';
  if (s === 'test' || s.startsWith('test')) return 'test';
  if (s === 'runtime' || s === 'runtimeonly') return 'runtime';
  if (s === 'provided' || s === 'compileonly' || s === 'annotationprocessor' || s === 'kapt' || s === 'ksp') return 'provided';
  return 'compile';
}

function stripXmlComments(xml) {
  return xml.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function xmlTag(block, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : '';
}

function resolveMavenProp(val, props) {
  if (!val) return '';
  return String(val).replace(/\$\{([^}]+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : m));
}

function isDynamicVersion(ver) {
  const v = String(ver || '').trim();
  if (!v) return false;
  if (/-SNAPSHOT$/i.test(v)) return true;
  if (/\+$/.test(v) || /\.\+/.test(v)) return true;
  if (/^(LATEST|RELEASE|latest\.release|latest\.integration)$/i.test(v)) return true;
  if (/^[\[(][^,]*,[^\]\)]*[\])]$/.test(v)) return true;
  return DYNAMIC_VER_RE.test(v);
}

function parsePomXml(text) {
  const clean = stripXmlComments(text);
  const props = {};
  const propsBlock = clean.match(/<properties\b[^>]*>([\s\S]*?)<\/properties>/i);
  if (propsBlock) {
    const tagRe = /<([A-Za-z0-9_.-]+)>([^<]*)<\/\1>/g;
    let pm;
    while ((pm = tagRe.exec(propsBlock[1])) !== null) {
      props[pm[1].trim()] = pm[2].trim();
    }
  }

  // Strip nested blocks to read top-level coordinates
  const topOnly = clean
    .replace(/<parent\b[^>]*>[\s\S]*?<\/parent>/gi, '')
    .replace(/<dependencies\b[^>]*>[\s\S]*?<\/dependencies>/gi, '')
    .replace(/<dependencyManagement\b[^>]*>[\s\S]*?<\/dependencyManagement>/gi, '')
    .replace(/<build\b[^>]*>[\s\S]*?<\/build>/gi, '')
    .replace(/<repositories\b[^>]*>[\s\S]*?<\/repositories>/gi, '')
    .replace(/<pluginRepositories\b[^>]*>[\s\S]*?<\/pluginRepositories>/gi, '')
    .replace(/<profiles\b[^>]*>[\s\S]*?<\/profiles>/gi, '');

  const parentBlock = (clean.match(/<parent\b[^>]*>([\s\S]*?)<\/parent>/i) || [])[1] || '';
  const groupId = xmlTag(topOnly, 'groupId') || xmlTag(parentBlock, 'groupId') || '(unspecified)';
  const artifactId = xmlTag(topOnly, 'artifactId') || '(unnamed)';
  const version = resolveMavenProp(xmlTag(topOnly, 'version') || xmlTag(parentBlock, 'version') || '(unspecified)', props);
  const packaging = xmlTag(topOnly, 'packaging') || 'jar';
  const javaVersion = props['java.version']
    || props['maven.compiler.release']
    || props['maven.compiler.target']
    || props['maven.compiler.source']
    || xmlTag(clean, 'release')
    || xmlTag(clean, 'target')
    || xmlTag(clean, 'source')
    || '(unspecified)';

  const dependencies = [];
  const plugins = [];
  const repositories = [];
  const modules = [];

  const depRe = /<dependency\b[^>]*>([\s\S]*?)<\/dependency>/gi;
  let m;
  while ((m = depRe.exec(clean)) !== null) {
    const body = m[1];
    const g = resolveMavenProp(xmlTag(body, 'groupId'), props);
    const a = resolveMavenProp(xmlTag(body, 'artifactId'), props);
    const rawVer = xmlTag(body, 'version');
    const v = resolveMavenProp(rawVer, props) || '(managed)';
    const rawScope = xmlTag(body, 'scope') || 'compile';
    if (!g && !a) continue;
    dependencies.push({
      groupId: g || '(missing)',
      artifactId: a || '(missing)',
      coord: `${g || '(missing)'}:${a || '(missing)'}`,
      version: v,
      rawVersion: rawVer || '(managed)',
      rawScope,
      scope: normalizeScope(rawScope),
      line: lineOfIndex(clean, m.index),
      raw: m[0].trim().replace(/\s+/g, ' ').slice(0, 260),
    });
  }

  const plugRe = /<plugin\b[^>]*>([\s\S]*?)<\/plugin>/gi;
  while ((m = plugRe.exec(clean)) !== null) {
    const body = m[1];
    const g = resolveMavenProp(xmlTag(body, 'groupId'), props) || 'org.apache.maven.plugins';
    const a = resolveMavenProp(xmlTag(body, 'artifactId'), props);
    const v = resolveMavenProp(xmlTag(body, 'version'), props) || '(managed)';
    if (!a) continue;
    plugins.push({
      groupId: g,
      artifactId: a,
      coord: `${g}:${a}`,
      version: v,
      line: lineOfIndex(clean, m.index),
      raw: m[0].trim().replace(/\s+/g, ' ').slice(0, 260),
    });
  }

  const repoRe = /<(repository|pluginRepository|snapshotRepository)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((m = repoRe.exec(clean)) !== null) {
    const body = m[2];
    const id = xmlTag(body, 'id') || m[1];
    const name = xmlTag(body, 'name') || id;
    const url = resolveMavenProp(xmlTag(body, 'url'), props);
    const user = xmlTag(body, 'username');
    const pass = xmlTag(body, 'password');
    const hasHardcodedCreds = Boolean(
      (user && !PLACEHOLDER_RE.test(user)) || (pass && !PLACEHOLDER_RE.test(pass)),
    );
    repositories.push({
      id,
      name,
      url: url || '(no url)',
      kind: m[1],
      hasHardcodedCreds,
      credDetail: hasHardcodedCreds ? 'Hardcoded <username>/<password> inside repository block' : '',
      line: lineOfIndex(clean, m.index),
      raw: m[0].trim().replace(/\s+/g, ' ').slice(0, 260),
    });
  }

  const modRe = /<module\b[^>]*>([^<]+)<\/module>/gi;
  while ((m = modRe.exec(clean)) !== null) {
    const modName = m[1].trim();
    if (!modName) continue;
    modules.push({
      name: modName,
      line: lineOfIndex(clean, m.index),
      raw: m[0].trim(),
    });
  }

  return {
    fileKind: 'pom.xml',
    project: { groupId, artifactId, version, packaging, javaVersion },
    dependencies,
    plugins,
    repositories,
    modules,
  };
}

function stripLineComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i).trim();
    }
  }
  return line.trim();
}

function parseGradleScript(text, isKts) {
  const lines = text.split(/\r?\n/);
  let groupId = '(unspecified)';
  let artifactId = '(project)';
  let version = '(unspecified)';
  let javaVersion = '(unspecified)';

  const dependencies = [];
  const plugins = [];
  const repositories = [];
  const modules = [];

  let inRepoBlock = false;
  let repoBraceDepth = 0;
  let currentRepo = null;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const code = stripLineComment(rawLine);
    if (!code || code.startsWith('/*') || code.startsWith('*')) continue;

    const grpMatch = code.match(/^group\s*=\s*['"]([^'"]+)['"]/);
    if (grpMatch) groupId = grpMatch[1];
    const verMatch = code.match(/^version\s*=\s*['"]([^'"]+)['"]/);
    if (verMatch) version = verMatch[1];
    const rootMatch = code.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
    if (rootMatch) artifactId = rootMatch[1];

    const javaMatch = code.match(/(?:sourceCompatibility|targetCompatibility)\s*=\s*(?:JavaVersion\.VERSION_)?['"]?([0-9_]+(?:\.[0-9]+)?)['"]?/i)
      || code.match(/jvmToolchain\(\s*(\d+)\s*\)/i)
      || code.match(/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/i);
    if (javaMatch) javaVersion = javaMatch[1].replace(/_/g, '.');

    // Plugins
    const ktsId = code.match(/^id\(\s*['"]([^'"]+)['"]\s*\)(?:\s*version\s*['"]([^'"]+)['"])?/);
    const groovyId = !ktsId && code.match(/^id\s+['"]([^'"]+)['"](?:\s+version\s+['"]([^'"]+)['"])?/);
    const kotlinPlug = !ktsId && !groovyId && code.match(/^kotlin\(\s*['"]([^'"]+)['"]\s*\)(?:\s*version\s*['"]([^'"]+)['"])?/);
    if (ktsId || groovyId || kotlinPlug) {
      const pm = ktsId || groovyId || kotlinPlug;
      const pid = kotlinPlug ? `org.jetbrains.kotlin.${pm[1]}` : pm[1];
      plugins.push({
        groupId: pid.includes('.') ? pid.split('.').slice(0, -1).join('.') : 'gradle-plugin',
        artifactId: pid,
        coord: pid,
        version: pm[2] || '(managed)',
        line: lineNo,
        raw: rawLine.trim(),
      });
    }

    // Modules (include)
    const incMatch = code.match(/^include\s*\(([^)]+)\)|^include\s+(.+)$/);
    if (incMatch) {
      const argStr = incMatch[1] || incMatch[2] || '';
      const qRe = /['"]([^'"]+)['"]/g;
      let qm;
      while ((qm = qRe.exec(argStr)) !== null) {
        modules.push({ name: qm[1], line: lineNo, raw: rawLine.trim() });
      }
    }

    // Repositories
    if (/\bjcenter\s*\(\s*\)/.test(code)) {
      repositories.push({
        id: 'jcenter',
        name: 'jcenter()',
        url: 'https://jcenter.bintray.com',
        kind: 'jcenter',
        hasHardcodedCreds: false,
        credDetail: '',
        line: lineNo,
        raw: rawLine.trim(),
      });
    } else if (/\b(mavenCentral|google|gradlePluginPortal|mavenLocal)\s*\(\s*\)/.test(code)) {
      const rm = code.match(/\b(mavenCentral|google|gradlePluginPortal|mavenLocal)\s*\(\s*\)/);
      repositories.push({
        id: rm[1],
        name: `${rm[1]}()`,
        url: rm[1] === 'mavenCentral' ? 'https://repo.maven.apache.org/maven2' : `${rm[1]}()`,
        kind: rm[1],
        hasHardcodedCreds: false,
        credDetail: '',
        line: lineNo,
        raw: rawLine.trim(),
      });
    }

    if (/\bmaven\s*\{/.test(code) || /\bivy\s*\{/.test(code)) {
      inRepoBlock = true;
      repoBraceDepth = (code.match(/\{/g) || []).length - (code.match(/\}/g) || []).length;
      currentRepo = {
        id: /\bivy\s*\{/.test(code) ? 'ivy' : 'maven',
        name: /\bivy\s*\{/.test(code) ? 'ivy repository' : 'maven repository',
        url: '(inline)',
        kind: /\bivy\s*\{/.test(code) ? 'ivy' : 'maven',
        hasHardcodedCreds: false,
        credDetail: '',
        line: lineNo,
        raw: rawLine.trim(),
      };
      const inlineUrl = code.match(/url\s*=?\s*(?:uri\()?\s*['"](https?:\/\/[^'"]+)['"]/i);
      if (inlineUrl) currentRepo.url = inlineUrl[1];
      repositories.push(currentRepo);
      if (repoBraceDepth <= 0) {
        inRepoBlock = false;
        currentRepo = null;
      }
    } else if (inRepoBlock && currentRepo) {
      const urlM = code.match(/url\s*=?\s*(?:uri\()?\s*['"](https?:\/\/[^'"]+)['"]/i);
      if (urlM) currentRepo.url = urlM[1];
      const credM = code.match(/\b(username|password)\s*=?\s*['"]([^'"]+)['"]/i);
      if (credM && !PLACEHOLDER_RE.test(credM[2])) {
        currentRepo.hasHardcodedCreds = true;
        currentRepo.credDetail = `Hardcoded ${credM[1]} literal in repository credentials block`;
      }
      repoBraceDepth += (code.match(/\{/g) || []).length - (code.match(/\}/g) || []).length;
      if (repoBraceDepth <= 0) {
        inRepoBlock = false;
        currentRepo = null;
      }
    }

    // Dependencies: implementation("g:a:v"), testImplementation 'g:a:v', api(libs.foo), etc.
    const depStr = code.match(/^(implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|testCompileOnly|annotationProcessor|kapt|ksp|compile|runtime|testCompile)\s*(?:\(\s*)?['"]([^'":]+):([^'":]+)(?::([^'"]*))?['"]/);
    if (depStr) {
      const rawScope = depStr[1];
      const g = depStr[2].trim();
      const a = depStr[3].trim();
      const v = (depStr[4] || '(managed)').trim();
      dependencies.push({
        groupId: g,
        artifactId: a,
        coord: `${g}:${a}`,
        version: v,
        rawVersion: v,
        rawScope,
        scope: normalizeScope(rawScope),
        line: lineNo,
        raw: rawLine.trim(),
      });
      continue;
    }

    // Map notation: implementation group: 'g', name: 'a', version: 'v'
    const depMap = code.match(/^(implementation|api|compileOnly|runtimeOnly|testImplementation|testRuntimeOnly|testCompileOnly|annotationProcessor|kapt|ksp)\s+group\s*:\s*['"]([^'"]+)['"]\s*,\s*name\s*:\s*['"]([^'"]+)['"](?:\s*,\s*version\s*:\s*['"]([^'"]+)['"])?/);
    if (depMap) {
      const rawScope = depMap[1];
      const g = depMap[2].trim();
      const a = depMap[3].trim();
      const v = (depMap[4] || '(managed)').trim();
      dependencies.push({
        groupId: g,
        artifactId: a,
        coord: `${g}:${a}`,
        version: v,
        rawVersion: v,
        rawScope,
        scope: normalizeScope(rawScope),
        line: lineNo,
        raw: rawLine.trim(),
      });
    }
  }

  return {
    fileKind: isKts ? 'build.gradle.kts' : 'build.gradle',
    project: { groupId, artifactId, version, packaging: 'gradle', javaVersion },
    dependencies,
    plugins,
    repositories,
    modules,
  };
}

function parseVersionsToml(text) {
  const lines = text.split(/\r?\n/);
  let section = '';
  const versions = {};
  const dependencies = [];
  const plugins = [];
  let javaVersion = '(unspecified)';

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const code = rawLine.replace(/#.*$/, '').trim();
    if (!code) continue;

    const secM = code.match(/^\[([^\]]+)\]$/);
    if (secM) {
      section = secM[1].trim().toLowerCase();
      continue;
    }

    const eqIdx = code.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = code.slice(0, eqIdx).trim();
    const val = code.slice(eqIdx + 1).trim();

    if (section === 'versions') {
      const vm = val.match(/^['"]([^'"]+)['"]/);
      if (vm) {
        versions[key] = vm[1];
        if (/^java$/i.test(key) || /^jvm$/i.test(key)) javaVersion = vm[1];
      }
      continue;
    }

    if (section === 'libraries') {
      const strM = val.match(/^['"]([^'":]+):([^'":]+)(?::([^'"]*))?['"]/);
      if (strM) {
        dependencies.push({
          groupId: strM[1],
          artifactId: strM[2],
          coord: `${strM[1]}:${strM[2]}`,
          version: strM[3] || '(managed)',
          rawVersion: strM[3] || '(managed)',
          rawScope: 'catalog',
          scope: 'compile',
          line: lineNo,
          raw: rawLine.trim(),
        });
        continue;
      }
      const modM = val.match(/module\s*=\s*['"]([^'":]+):([^'":]+)['"]/);
      const grpM = val.match(/group\s*=\s*['"]([^'"]+)['"]/);
      const nameM = val.match(/name\s*=\s*['"]([^'"]+)['"]/);
      const vRefM = val.match(/version\.ref\s*=\s*['"]([^'"]+)['"]/);
      const vLitM = val.match(/\bversion\s*=\s*['"]([^'"]+)['"]/);
      const g = modM ? modM[1] : (grpM ? grpM[1] : '');
      const a = modM ? modM[2] : (nameM ? nameM[1] : '');
      if (g && a) {
        const v = vRefM ? (versions[vRefM[1]] || `ref:${vRefM[1]}`) : (vLitM ? vLitM[1] : '(managed)');
        dependencies.push({
          groupId: g,
          artifactId: a,
          coord: `${g}:${a}`,
          version: v,
          rawVersion: vRefM ? `version.ref=${vRefM[1]}` : v,
          rawScope: 'catalog',
          scope: 'compile',
          line: lineNo,
          raw: rawLine.trim(),
        });
      }
      continue;
    }

    if (section === 'plugins') {
      const idM = val.match(/id\s*=\s*['"]([^'"]+)['"]/);
      const vRefM = val.match(/version\.ref\s*=\s*['"]([^'"]+)['"]/);
      const vLitM = val.match(/\bversion\s*=\s*['"]([^'"]+)['"]/);
      if (idM) {
        const pid = idM[1];
        const v = vRefM ? (versions[vRefM[1]] || `ref:${vRefM[1]}`) : (vLitM ? vLitM[1] : '(managed)');
        plugins.push({
          groupId: pid.includes('.') ? pid.split('.').slice(0, -1).join('.') : 'gradle-plugin',
          artifactId: pid,
          coord: pid,
          version: v,
          line: lineNo,
          raw: rawLine.trim(),
        });
      }
    }
  }

  return {
    fileKind: 'libs.versions.toml',
    project: { groupId: 'version-catalog', artifactId: 'libs.versions.toml', version: '(catalog)', packaging: 'toml', javaVersion },
    dependencies,
    plugins,
    repositories: [],
    modules: [],
  };
}

function parseBuildFile(input, fileName = 'pom.xml') {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input || '');
  const totalLines = text ? text.split(/\r?\n/).length : 0;
  const baseName = String(fileName || 'pom.xml').split(/[\\/]/).pop().toLowerCase();

  let raw;
  if (baseName.endsWith('.xml') || (!baseName.endsWith('.gradle') && !baseName.endsWith('.kts') && !baseName.endsWith('.toml') && text.trim().startsWith('<'))) {
    raw = parsePomXml(text);
  } else if (baseName.endsWith('.toml')) {
    raw = parseVersionsToml(text);
  } else {
    raw = parseGradleScript(text, baseName.endsWith('.kts'));
  }

  const rows = [];
  let rowIndex = 0;
  function addRow(entry) {
    rowIndex += 1;
    const row = {
      index: rowIndex,
      line: entry.line,
      name: entry.name,
      kind: entry.kind,
      section: entry.section,
      signature: entry.signature,
      badge: entry.badge || '',
      risk: 'ok',
      errorCount: 0,
      warningCount: 0,
      findings: [],
      raw: entry.raw || '',
      attrs: entry.attrs || [],
    };
    rows.push(row);
    return row;
  }

  const depRows = raw.dependencies.map((d) => {
    const row = addRow({
      line: d.line,
      name: d.coord,
      kind: 'dependency',
      section: d.scope,
      signature: `${d.version} (${d.rawScope})`,
      badge: d.scope,
      raw: d.raw,
      attrs: [
        { key: 'Group ID', value: d.groupId },
        { key: 'Artifact ID', value: d.artifactId },
        { key: 'Version', value: d.version },
        { key: 'Declared Scope', value: d.rawScope },
        { key: 'Matrix Scope', value: d.scope },
      ],
    });
    return { ...d, _row: row };
  });

  const plugRows = raw.plugins.map((p) => {
    const row = addRow({
      line: p.line,
      name: p.coord,
      kind: 'plugin',
      section: 'plugins',
      signature: p.version,
      badge: 'plugin',
      raw: p.raw,
      attrs: [
        { key: 'Plugin ID', value: p.coord },
        { key: 'Version', value: p.version },
      ],
    });
    return { ...p, _row: row };
  });

  const repoRows = raw.repositories.map((r) => {
    const row = addRow({
      line: r.line,
      name: r.name,
      kind: 'repository',
      section: 'repositories',
      signature: r.url,
      badge: r.kind,
      raw: r.raw,
      attrs: [
        { key: 'Repository ID', value: r.id },
        { key: 'Kind', value: r.kind },
        { key: 'URL', value: r.url },
        { key: 'Hardcoded Credentials', value: r.hasHardcodedCreds ? 'yes' : 'no' },
      ],
    });
    return { ...r, _row: row };
  });

  const modRows = raw.modules.map((mod) => {
    const row = addRow({
      line: mod.line,
      name: mod.name,
      kind: 'module',
      section: 'modules',
      signature: 'subproject module',
      badge: 'module',
      raw: mod.raw,
      attrs: [{ key: 'Module', value: mod.name }],
    });
    return { ...mod, _row: row };
  });

  const findings = [];
  function addFinding(f, row) {
    findings.push(f);
    if (row) {
      row.findings.push(f);
      if (f.severity === 'error') {
        row.errorCount += 1;
        row.risk = 'error';
      } else {
        row.warningCount += 1;
        if (row.risk !== 'error') row.risk = 'warn';
      }
    }
  }

  // Finding 1 & 4: -SNAPSHOT / + dynamic version and duplicate groupId:artifactId
  const seenCoords = new Map();
  for (const d of depRows) {
    if (isDynamicVersion(d.version)) {
      addFinding({
        severity: 'warning',
        category: 'Pinning',
        rule: 'snapshot-or-dynamic-version',
        line: d.line,
        target: `${d.coord}:${d.version}`,
        message: `Dependency "${d.coord}" uses non-pinned version "${d.version}". Pin an exact release version for reproducible builds.`,
      }, d._row);
    }
    const key = d.coord.toLowerCase();
    if (seenCoords.has(key)) {
      addFinding({
        severity: 'warning',
        category: 'Hygiene',
        rule: 'duplicate-dependency',
        line: d.line,
        target: d.coord,
        message: `Duplicate dependency "${d.coord}" (first declared at line ${seenCoords.get(key)}).`,
      }, d._row);
    } else {
      seenCoords.set(key, d.line);
    }
  }

  // Finding 2, 3 & 5: http:// repo, hardcoded credentials, deprecated jcenter()
  for (const r of repoRows) {
    if (/^http:\/\//i.test(r.url)) {
      addFinding({
        severity: 'error',
        category: 'Security',
        rule: 'insecure-http-repo',
        line: r.line,
        target: r.url,
        message: `Repository "${r.name}" uses unencrypted HTTP (${r.url}). Switch to HTTPS to prevent artifact tampering.`,
      }, r._row);
    }
    if (r.hasHardcodedCreds) {
      addFinding({
        severity: 'error',
        category: 'Security',
        rule: 'hardcoded-repo-credentials',
        line: r.line,
        target: r.name,
        message: `${r.credDetail}. Move credentials to environment variables or ~/.m2/settings.xml.`,
      }, r._row);
    }
    if (r.kind === 'jcenter' || /jcenter\.bintray\.com/i.test(r.url)) {
      addFinding({
        severity: 'warning',
        category: 'Deprecation',
        rule: 'deprecated-jcenter',
        line: r.line,
        target: r.name,
        message: `Repository "${r.name}" references deprecated JCenter. Migrate to mavenCentral().`,
      }, r._row);
    }
  }

  const scopeMatrix = { compile: 0, test: 0, runtime: 0, provided: 0 };
  for (const d of depRows) {
    if (Object.prototype.hasOwnProperty.call(scopeMatrix, d.scope)) {
      scopeMatrix[d.scope] += 1;
    } else {
      scopeMatrix.compile += 1;
    }
  }

  const findingErrors = findings.filter((f) => f.severity === 'error').length;
  const findingWarnings = findings.filter((f) => f.severity === 'warning').length;

  return {
    fileKind: raw.fileKind,
    project: raw.project,
    totalLines,
    dependencies: depRows,
    plugins: plugRows,
    repositories: repoRows,
    modules: modRows,
    scopeMatrix,
    findings,
    rows,
    stats: {
      rowCount: rows.length,
      depCount: depRows.length,
      pluginCount: plugRows.length,
      repoCount: repoRows.length,
      moduleCount: modRows.length,
      findingErrors,
      findingWarnings,
    },
  };
}

function buildAuditMarkdown(entries) {
  const lines = [
    '# Maven & Gradle Dependency Pinning and Repository Security Audit',
    '',
    `Audited ${entries.length} build file${entries.length === 1 ? '' : 's'} offline (zero Maven/Gradle JVM or network calls).`,
    '',
    '## Summary',
    '',
    '| File | Kind | Java | Dependencies | Plugins | Repos | Errors | Warnings |',
    '|---|---|---|---:|---:|---:|---:|---:|',
  ];
  for (const { fileName, parsed } of entries) {
    const s = parsed.stats;
    lines.push(`| \`${fileName}\` | ${parsed.fileKind} | ${parsed.project.javaVersion} | ${s.depCount} | ${s.pluginCount} | ${s.repoCount} | ${s.findingErrors} | ${s.findingWarnings} |`);
  }
  lines.push('');

  for (const { fileName, parsed } of entries) {
    lines.push(`## ${fileName}`);
    lines.push('');
    lines.push(`- **Coordinates:** \`${parsed.project.groupId}:${parsed.project.artifactId}:${parsed.project.version}\``);
    lines.push(`- **Java version:** \`${parsed.project.javaVersion}\``);
    lines.push(`- **Scope matrix:** compile=${parsed.scopeMatrix.compile}, test=${parsed.scopeMatrix.test}, runtime=${parsed.scopeMatrix.runtime}, provided=${parsed.scopeMatrix.provided}`);
    lines.push('');
    if (!parsed.findings.length) {
      lines.push('No static dependency-pinning or repository-security findings.');
      lines.push('');
    } else {
      lines.push('| Severity | Rule | Line | Target | Finding |');
      lines.push('|---|---|---:|---|---|');
      for (const f of parsed.findings) {
        lines.push(`| ${f.severity.toUpperCase()} | \`${f.rule}\` | ${f.line} | \`${f.target}\` | ${f.message} |`);
      }
      lines.push('');
    }
  }
  return `${lines.join('\n')}\n`;
}

function buildDiffMarkdown(leftName, left, rightName, right) {
  const leftDeps = new Map(left.dependencies.map((d) => [d.coord, d]));
  const rightDeps = new Map(right.dependencies.map((d) => [d.coord, d]));
  const allCoords = Array.from(new Set([...leftDeps.keys(), ...rightDeps.keys()])).sort();

  const added = [];
  const removed = [];
  const changed = [];
  for (const coord of allCoords) {
    const a = leftDeps.get(coord);
    const b = rightDeps.get(coord);
    if (!a && b) added.push(b);
    else if (a && !b) removed.push(a);
    else if (a && b && (a.version !== b.version || a.scope !== b.scope)) {
      changed.push({ coord, leftVer: a.version, rightVer: b.version, leftScope: a.scope, rightScope: b.scope });
    }
  }

  const lines = [
    `# Build File Diff: ${leftName} vs ${rightName}`,
    '',
    `- **Left:** \`${leftName}\` (${left.fileKind}, Java ${left.project.javaVersion}, ${left.stats.depCount} dependencies)`,
    `- **Right:** \`${rightName}\` (${right.fileKind}, Java ${right.project.javaVersion}, ${right.stats.depCount} dependencies)`,
    '',
    '## Dependency Changes',
    '',
    `- Added: ${added.length}`,
    `- Removed: ${removed.length}`,
    `- Version or scope changed: ${changed.length}`,
    '',
  ];
  if (changed.length) {
    lines.push('| Artifact | Left Version (Scope) | Right Version (Scope) |');
    lines.push('|---|---|---|');
    for (const c of changed) {
      lines.push(`| \`${c.coord}\` | \`${c.leftVer}\` (${c.leftScope}) | \`${c.rightVer}\` (${c.rightScope}) |`);
    }
    lines.push('');
  }
  if (added.length) {
    lines.push('### Added Dependencies', '');
    for (const d of added) lines.push(`- \`${d.coord}:${d.version}\` (${d.scope})`);
    lines.push('');
  }
  if (removed.length) {
    lines.push('### Removed Dependencies', '');
    for (const d of removed) lines.push(`- \`${d.coord}:${d.version}\` (${d.scope})`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function buildInventoryMarkdown(parsed, fileName) {
  const lines = [
    `# Maven & Gradle Artifact Inventory: ${fileName}`,
    '',
    `- **Build kind:** ${parsed.fileKind}`,
    `- **Coordinates:** \`${parsed.project.groupId}:${parsed.project.artifactId}:${parsed.project.version}\``,
    `- **Java version:** \`${parsed.project.javaVersion}\``,
    `- **Scope matrix:** compile=${parsed.scopeMatrix.compile}, test=${parsed.scopeMatrix.test}, runtime=${parsed.scopeMatrix.runtime}, provided=${parsed.scopeMatrix.provided}`,
    '',
    '## Dependencies',
    '',
    '| Line | Group ID | Artifact ID | Version | Scope |',
    '|---:|---|---|---|---|',
  ];
  for (const d of parsed.dependencies) {
    lines.push(`| ${d.line} | \`${d.groupId}\` | \`${d.artifactId}\` | \`${d.version}\` | ${d.scope} |`);
  }
  lines.push('');
  if (parsed.plugins.length) {
    lines.push('## Plugins', '', '| Line | Plugin | Version |', '|---:|---|---|');
    for (const p of parsed.plugins) lines.push(`| ${p.line} | \`${p.coord}\` | \`${p.version}\` |`);
    lines.push('');
  }
  if (parsed.repositories.length) {
    lines.push('## Repositories', '', '| Line | Repository | URL |', '|---:|---|---|');
    for (const r of parsed.repositories) lines.push(`| ${r.line} | \`${r.name}\` | \`${r.url}\` |`);
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildInventoryCsv(parsed) {
  const out = ['Category,Section,Name,Value,Status,Line'];
  for (const r of parsed.rows) {
    out.push([r.kind, r.section, r.name, r.signature, r.risk, r.line].map(csvCell).join(','));
  }
  return `${out.join('\n')}\n`;
}

module.exports = {
  parseBuildFile,
  isDynamicVersion,
  normalizeScope,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryMarkdown,
  buildInventoryCsv,
};
