# Maven & Gradle Build Auditor for VS Code

Inspect `pom.xml`, `build.gradle`, `build.gradle.kts` and `libs.versions.toml` files in VS Code without starting a JVM, running Maven or Gradle, or calling any cloud service. Large Java and Kotlin build files often hide `-SNAPSHOT` or `+` dynamic versions, unencrypted `http://` repositories, hardcoded repository credentials, duplicate `groupId:artifactId` declarations, or deprecated `jcenter()` entries. This extension parses Maven and Gradle build files locally in plain JavaScript with zero JVM execution and zero network calls.

![Maven & Gradle Build Auditor showing dependencies, plugins, repositories, modules, Java scope matrix, and static findings](images/screenshot.png)

## What it opens

- `pom.xml` Maven project files (coordinates, Java version properties, dependencies, plugins, repositories and modules).
- `build.gradle` and `build.gradle.kts` Gradle Groovy and Kotlin DSL build scripts.
- `libs.versions.toml` Gradle version catalogs (`[versions]`, `[libraries]` and `[plugins]`).
- Any matching file via the Command Palette or Explorer context menu (Open in Maven & Gradle Build Auditor).
- Nothing to install, no Maven or Gradle daemon started, no cloud or network calls.

## The free part

- Project header summary: shows the build format, coordinates, Java version, total lines and counts for dependencies, plugins, repositories and modules.
- Dependency, plugin, repository and module explorer: searchable, filterable table with line numbers and property inspection.
- Java version and scope matrix: groups dependencies across `compile`, `test`, `runtime` and `provided` scopes.
- Static findings: flags `-SNAPSHOT` or `+` dynamic versions, unencrypted `http://` repository URLs, hardcoded repository credentials, duplicate `groupId:artifactId` entries, and deprecated `jcenter()` repositories.

## The Pro tools, with 1 free try

Pro adds the audit, diff and export steps: generate a Markdown dependency-pinning and repository-security audit for one file or a folder, compare two `pom.xml` or `build.gradle` files in Markdown, or export Markdown and CSV artifact and scope inventories locally. Your first try of each Pro tool is free. Zovo Pro is USD 19 once, and the team licence is USD 59.

## Why not plain text

Reading a 600-line `pom.xml` or `build.gradle.kts` in plain text makes it easy to miss an unencrypted `http://` repository, a hardcoded password inside a credentials block, a `-SNAPSHOT` dependency, a duplicate artifact, or a leftover `jcenter()` call. A local auditor puts dependencies, plugins, repositories, scope totals and findings on one screen.

## More tools by Zovo

See full docs and install options at [vscode.zovo.one/extensions/zovo-maven-gradle-viewer/](https://vscode.zovo.one/extensions/zovo-maven-gradle-viewer/), browse all Zovo VS Code extensions at [vscode.zovo.one](https://vscode.zovo.one/), or explore [Zovo Pro](https://vscode.zovo.one/pro/).
