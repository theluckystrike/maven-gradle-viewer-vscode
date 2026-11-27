'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  parseBuildFile,
  buildAuditMarkdown,
  buildDiffMarkdown,
  buildInventoryMarkdown,
  buildInventoryCsv,
} = require('../src/mvnview');
const { BuildViewModel } = require('../src/view');
const { editorHtml, csp } = require('../src/html');

const pomPath = path.join(__dirname, '..', 'samples', 'pom.xml');
const gradlePath = path.join(__dirname, '..', 'samples', 'build.gradle.kts');
const tomlPath = path.join(__dirname, '..', 'samples', 'libs.versions.toml');
const pomText = fs.readFileSync(pomPath, 'utf8');
const gradleText = fs.readFileSync(gradlePath, 'utf8');
const tomlText = fs.readFileSync(tomlPath, 'utf8');

test('parseBuildFile parses pom.xml coordinates, java version, scopes, plugins, repos and modules', () => {
  const p = parseBuildFile(pomText, 'pom.xml');
  assert.equal(p.fileKind, 'pom.xml');
  assert.equal(p.project.groupId, 'com.acme.payments');
  assert.equal(p.project.artifactId, 'billing-service');
  assert.equal(p.project.javaVersion, '21');
  assert.equal(p.dependencies.length, 6);
  assert.equal(p.plugins.length, 1);
  assert.equal(p.repositories.length, 2);
  assert.equal(p.modules.length, 2);
  assert.equal(p.scopeMatrix.compile, 2);
  assert.equal(p.scopeMatrix.runtime, 2);
  assert.equal(p.scopeMatrix.provided, 1);
  assert.equal(p.scopeMatrix.test, 1);
});

test('static findings catch SNAPSHOT/dynamic version, http:// repo, hardcoded credentials, duplicate dep and jcenter', () => {
  const p = parseBuildFile(pomText, 'pom.xml');
  const rules = new Set(p.findings.map((f) => f.rule));
  assert.ok(rules.has('snapshot-or-dynamic-version'));
  assert.ok(rules.has('insecure-http-repo'));
  assert.ok(rules.has('hardcoded-repo-credentials'));
  assert.ok(rules.has('duplicate-dependency'));
  assert.ok(rules.has('deprecated-jcenter'));
});

test('clean build.gradle.kts produces zero findings and maps Gradle scopes into scopeMatrix', () => {
  const p = parseBuildFile(gradleText, 'build.gradle.kts');
  assert.equal(p.fileKind, 'build.gradle.kts');
  assert.equal(p.project.javaVersion, '21');
  assert.equal(p.dependencies.length, 4);
  assert.equal(p.plugins.length, 2);
  assert.equal(p.repositories.length, 1);
  assert.equal(p.scopeMatrix.compile, 1);
  assert.equal(p.scopeMatrix.runtime, 1);
  assert.equal(p.scopeMatrix.provided, 1);
  assert.equal(p.scopeMatrix.test, 1);
  assert.equal(p.findings.length, 0);
});

test('Gradle Groovy build.gradle catches + dynamic version and jcenter()', () => {
  const groovy = `
repositories {
  jcenter()
  maven {
    url = 'http://insecure.local/repo'
    credentials {
      username = 'admin'
      password = 'plaintext-password'
    }
  }
}
dependencies {
  implementation 'com.google.guava:guava:33.+'
}
`;
  const p = parseBuildFile(groovy, 'build.gradle');
  const rules = new Set(p.findings.map((f) => f.rule));
  assert.ok(rules.has('deprecated-jcenter'));
  assert.ok(rules.has('insecure-http-repo'));
  assert.ok(rules.has('hardcoded-repo-credentials'));
  assert.ok(rules.has('snapshot-or-dynamic-version'));
});

test('parseBuildFile parses libs.versions.toml version catalog', () => {
  const p = parseBuildFile(tomlText, 'libs.versions.toml');
  assert.equal(p.fileKind, 'libs.versions.toml');
  assert.equal(p.project.javaVersion, '21');
  assert.equal(p.dependencies.length, 2);
  assert.equal(p.dependencies[0].version, '3.3.4');
  assert.equal(p.plugins.length, 1);
  assert.equal(p.findings.length, 0);
});

test('BuildViewModel filters by kind, findings and text', () => {
  const p = parseBuildFile(pomText, 'pom.xml');
  const vm = new BuildViewModel(p, 'pom.xml', pomText.length);
  assert.equal(vm.totalCount(), p.rows.length);
  assert.equal(vm.setFilter({ kind: 'dependency' }), 6);
  assert.equal(vm.setFilter({ kind: 'plugin' }), 1);
  assert.equal(vm.setFilter({ kind: 'repository' }), 2);
  assert.equal(vm.setFilter({ kind: 'module' }), 2);
  assert.ok(vm.setFilter({ kind: 'findings' }) >= 4);
  assert.ok(vm.setFilter({ text: 'postgresql' }) >= 2);
  const d = vm.detail(1);
  assert.ok(d && d.name && Array.isArray(d.attrs));
});

test('buildAuditMarkdown, buildDiffMarkdown, buildInventoryMarkdown and buildInventoryCsv produce valid output', () => {
  const left = parseBuildFile(pomText, 'pom.xml');
  const right = parseBuildFile(gradleText, 'build.gradle.kts');
  const audit = buildAuditMarkdown([{ fileName: 'pom.xml', parsed: left }]);
  assert.ok(audit.includes('# Maven & Gradle Dependency Pinning and Repository Security Audit'));
  assert.ok(audit.includes('insecure-http-repo'));

  const diff = buildDiffMarkdown('pom.xml', left, 'build.gradle.kts', right);
  assert.ok(diff.includes('Dependency Changes'));
  assert.ok(diff.includes('ledger-sdk'));

  const md = buildInventoryMarkdown(left, 'pom.xml');
  assert.ok(md.includes('## Dependencies'));
  assert.ok(md.includes('spring-boot-starter-web'));

  const csv = buildInventoryCsv(left);
  assert.ok(csv.startsWith('Category,Section,Name,Value,Status,Line\n'));
  assert.ok(csv.includes('spring-boot-starter-web'));
});

test('editorHtml enforces strict CSP with nonce', () => {
  const c = csp('vscode-webview:', 'abc123');
  assert.ok(c.includes("default-src 'none'"));
  assert.ok(c.includes("script-src 'nonce-abc123'"));
  const html = editorHtml({ cspSource: 'vscode-webview:', script: 'v.js', styleUri: 'v.css', title: 'pom.xml', nonce: 'abc123' });
  assert.ok(html.includes('nonce="abc123"'));
  assert.ok(html.includes('zovoMvnview.getPro'));
});
