# Releasing / actualizaciones

## Publicar una actualización (1 comando)
```
npm run release -- patch            # o minor | major | x.y.z
npm run release:dry                 # prueba: compila y firma, restaura versión, no publica
```
Hace: tests → bump (package.json, tauri.conf.json, Cargo.toml) → build NSIS firmado de
Kite Code → copia a `feed/studio/` + `latest.json` → arranca solo el
feed server (`http://127.0.0.1:9101`) si no está corriendo → verifica el feed.
Si falla, restaura las versiones. No toca git en modo local.

## Verificación al buildear / publicar

- Las pruebas Desktop CDP E2E y la revisión visual ocurren **una sola vez al cerrar el ODD** (Nivel 2 o Nivel 3 en [`.agents/skills/kite-delivery-loop/SKILL.md`](../.agents/skills/kite-delivery-loop/SKILL.md)), no al empaquetar una release.
- Al buildear o publicar (`npm run release`, `npm run release:fast`, `npm run build:installer`), `release.mjs` ejecuta `verify:ipc` (~1 s) + tests unitarios (`npm test`, o `verify:ipc` + `tsc --noEmit` en paralelo + resolución estática de suites Vitest en `--fast`, o `--skip-tests` si ya pasaron sin ediciones posteriores) + `tauri build --features custom-protocol` (con `CARGO_PROFILE_RELEASE_INCREMENTAL=true` en `--channel local` salvo `--no-incremental`), sincroniza `feed/marketplace` podando huérfanos y compila el binario acompañante `kite.exe` desde el crate independiente `kite-cli` (`cargo build --release -p kite-cli --bin kite`, desactivable con `--no-kite-cli`).
- Para actualizaciones locales rápidas sin re-ejecutar el instalador NSIS cuando solo cambiaron ejecutables, usar `npm run update:fast` (`update-and-launch.ps1 -Fast`).
- `npm run verify:gate -- --profile full` queda reservado exclusivamente para auditorías manuales de hito o pre-major, nunca como paso de rutina en cada patch.

## Cómo se entera la app
- Al abrir (8 s después, solo build release) y con el botón **Buscar** en la barra lateral.
- Errores clasificados (`network`, `signature`, `feed-not-found`, `no-asset`, `permissions`,
  `installer`, `unknown`) con detalle y "Copiar diagnóstico"; todo queda en `app.log`.
- Cambiar el feed sin recompilar: variable de entorno `KITE_UPDATE_URL`.

## Canales de publicación (`--channel local` vs `--channel public`)

`scripts/release.mjs` soporta dos canales sin modificar `src-tauri/tauri.conf.json` en disco:

- **`--channel local` (por defecto)**: preserva el flujo diario de desarrollo local con el servidor en `http://127.0.0.1:9101`, copia los artefactos a `feed/studio/` y sincroniza `kite.exe`.
- **`--channel public`**: genera una compilación firmada orientada a distribución pública por HTTPS:
  - Requiere `KITE_PUBLIC_UPDATER_ENDPOINT` (o `--public-endpoint=https://...`), validado estrictamente como URL `https://` pública (rechaza `http://`, `localhost`, `127.0.0.1` y `::1`).
  - Resuelve la URL base de descarga mediante `KITE_PUBLIC_ASSET_BASE_URL` (o `--public-asset-base=https://...`), GitHub Releases si se pasa `--github`, o el directorio padre HTTPS de `KITE_PUBLIC_UPDATER_ENDPOINT` cuando termina en `.json`.
  - Inyecta un archivo temporal `--config` en `npx tauri build` que fija `plugins.updater.endpoints` al endpoint público y establece `dangerousInsecureTransportProtocol: false`, eliminando el archivo temporal en `finally` para mantener intacto `src-tauri/tauri.conf.json`.
  - Verifica que el archivo `.sig` generado sea base64 válido y no esté vacío antes de emitir `latest.json`.
  - Sin `--github`, deposita el instalador, `.sig`, `latest.json`, `studio-latest.json` y `channel-summary.json` en `releases/v<versión>/` sin iniciar el servidor de feed local ni copiar archivos a `feed/studio/`.

Ejemplo para release pública hacia CDN/bucket HTTPS o GitHub Releases:
```bash
KITE_PUBLIC_UPDATER_ENDPOINT=https://releases.kitecode.dev/studio/latest.json \
KITE_PUBLIC_ASSET_BASE_URL=https://releases.kitecode.dev/studio/v0.1.118 \
npm run release -- patch --channel=public
```

```bash
KITE_PUBLIC_UPDATER_ENDPOINT=https://github.com/<owner>/<repo>/releases/latest/download/latest.json \
npm run release -- patch --channel=public --github
```

## Exportar y publicar Template Packs en CDN (`templates.kitecode.dev/v1/`)

Para generar el paquete estático de template packs, region mods y vistas previas listo para CDN:
```bash
npm run templates:export-cdn
```
Por defecto utiliza `--base-url=https://templates.kitecode.dev/v1` y escribe la salida en `template-packs/dist/` (directorio ignorado por Git):
- Reutiliza `build-template-catalog.mjs` para construir `catalog.json`, `mods-catalog.json`, `packs/*.json`, `mods/*.json` y `previews/**/*` con URLs absolutas HTTPS.
- Verifica que cada `downloadUrl` y `previewImageUrl` corresponda a un archivo emitido cuyo SHA-256 coincida con los metadatos del catálogo.
- Genera `manifest.json` (inventario determinista con `schemaVersion`, `counts`, `totalBytes` y `sha256` por archivo) y `_headers` compatible con Cloudflare Pages (CORS `*` y reglas `Cache-Control`). Se puede omitir `_headers` con `--no-headers` o exigir todas las vistas previas con `--strict-previews`.
- Publicar el contenido de `template-packs/dist/` en Cloudflare Pages/R2 o como artefactos de GitHub Releases bajo `https://templates.kitecode.dev/v1/`.

## Pasar a GitHub (cuando haya repo)
1. `git remote add origin ...`
2. Definir `KITE_PUBLIC_UPDATER_ENDPOINT=https://github.com/<owner>/<repo>/releases/latest/download/latest.json`
3. `npm run release -- patch --channel=public --github`

## Clave de firma del updater (Minisign)
`~/.tauri/kite.key` (sin contraseña). **Respaldarla**: sin ella las apps instaladas no actualizan.

> **Importante:** La clave Minisign solo autentica el manifiesto `latest.json` dentro del updater de Tauri; Windows SmartScreen y Microsoft Defender **no** la reconocen como firma de editor. Para distribución pública en Windows es obligatorio firmar con **Authenticode** (sección siguiente).

## Firma Authenticode en Windows (SmartScreen y Antivirus)

`scripts/release.mjs` y `scripts/release-signing.mjs` inyectan `bundle.windows.signCommand` mediante un `--config` temporal (sin modificar `src-tauri/tauri.conf.json` ni guardar contraseñas en disco), firman `kite-code.exe`, el instalador NSIS y `kite.exe`, y validan las firmas con `Get-AuthenticodeSignature`.

En `--channel public` sobre Windows, el release **aborta por defecto** si no hay un backend Authenticode configurado (para pruebas internas sin firma, pasar explícitamente `--allow-unsigned-public`).

### Backends soportados (en orden de prioridad)

1. **Comando personalizado** (`KITE_WIN_SIGN_COMMAND` o `--sign-command="..."`): debe incluir el marcador `%1` que Tauri reemplaza por cada binario.
2. **Microsoft Trusted Signing (recomendado para lanzamientos públicos)** — reputación inmediata en SmartScreen con sello de tiempo RFC 3161 (`http://timestamp.acs.microsoft.com`):
   ```powershell
   $env:KITE_TRUSTED_SIGNING_ENDPOINT = "https://eus.codesigning.azure.net"
   $env:KITE_TRUSTED_SIGNING_ACCOUNT  = "<tu-cuenta-trusted-signing>"
   $env:KITE_TRUSTED_SIGNING_PROFILE  = "<tu-perfil-public-trust>"
   # Opcional si Azure.CodeSigning.Dlib.dll no está en la ruta estándar de ClientTools/NuGet:
   # $env:KITE_TRUSTED_SIGNING_DLIB   = "C:\ruta\Azure.CodeSigning.Dlib.dll"
   npm run release -- patch --channel=public
   ```
3. **Almacén de certificados de Windows (EV/OV/HSM)** — SHA-256 + timestamp RFC 3161 (`http://timestamp.digicert.com` por defecto, personalizable con `KITE_WIN_TIMESTAMP_URL`):
   ```powershell
   $env:KITE_WIN_CERT_THUMBPRINT = "<SHA1-o-SHA256-hex>"
   # Opcional si el certificado está en LocalMachine:
   # $env:KITE_WIN_CERT_MACHINE_STORE = "1"
   ```
4. **Certificado PFX / PKCS#12**:
   ```powershell
   $env:KITE_WIN_PFX_PATH     = "C:\ruta\segura\kite-signing.pfx"
   $env:KITE_WIN_PFX_PASSWORD = "<secret>" # leído solo desde env, nunca escrito a archivos temporales
   ```

## Verificación pre-release con Windows Defender (`verify:defender`)

Antes de sincronizar o publicar binarios en Windows, el pipeline ejecuta `MpCmdRun.exe -Scan -ScanType 3 -DisableRemediation` sobre `kite-code.exe`, `kite.exe` y el instalador NSIS más reciente para detectar falsos positivos ML (`Bearfoos!ml`, `Wacatac!ml`, etc.) antes de que lleguen a los usuarios:

```bash
npm run verify:defender
node scripts/quality/verify-defender.mjs --strict --json
```

En `scripts/release.mjs` este chequeo corre automáticamente (solo se puede omitir con `--skip-av-scan`).

### Si un falso positivo reaparece en una release pública
1. Confirmar que todos los `.exe` están firmados con Authenticode (`node scripts/release-signing.mjs --verify-file <ruta.exe>`).
2. Enviar el instalador o binario afectado en [Microsoft Security Intelligence — Submit a file for malware analysis](https://www.microsoft.com/en-us/wdsi/filesubmission) seleccionando **Software developer** e indicando que el archivo es un falso positivo firmado.

## Primer uso
Instalar una vez a mano un build que ya incluya el updater; desde ahí es automático.
