#!/usr/bin/env bash
# Despliegue de clipscout: la ÚNICA vía para poner una versión nueva en marcha.
#
#   ./desplegar.sh             comprueba, prueba, copia los datos, construye, arranca y verifica
#   ./desplegar.sh --simular   hace las comprobaciones y las pruebas (1–2) y dice qué haría en 3–7
#   ./desplegar.sh --volver    vuelve a la imagen anterior (clipscout:anterior)
#
# Si un paso falla, para ahí y no toca lo desplegado (pasado el paso 5, vuelve a la imagen
# anterior). Nunca encadenar pasos con «;»: cada uno se comprueba.
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$RAIZ"

IMAGEN="clipscout"
CONTENEDOR="clipscout"
DATOS="$RAIZ/data"
RESPALDOS="$DATOS/respaldos-despliegue"
MIN_LIBRE_GB=5
VERSION="$(node -p "require('./package.json').version")"

SIMULAR=0
VOLVER=0
for a in "$@"; do
  case "$a" in
    --simular) SIMULAR=1 ;;
    --volver) VOLVER=1 ;;
    -h | --ayuda) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "Opción desconocida: $a" >&2; exit 2 ;;
  esac
done

paso() { echo; echo "── $* ──"; }
ok() { echo "   ✓ $*"; }
mal() { echo "   ✗ $*" >&2; }
haria() { echo "   (simulado) haría: $*"; }
no_se_despliega() { mal "$*"; echo; echo "No se despliega." >&2; exit 1; }

# El puerto publicado (HOST_PORT del .env, o el de compose.yaml).
puerto() {
  local p=""
  if [[ -f .env ]]; then p="$(grep -E '^\s*HOST_PORT\s*=' .env | tail -1 | cut -d= -f2- | tr -d ' "'"'" || true)"; fi
  echo "${p:-3001}"
}
# Destino: este equipo, o con CLIPSCOUT_REMOTO=usuario@host (en el entorno o en .desplegar.env, no
# versionado) otro servidor por SSH: allí corren Docker, la copia de los datos y la clave de la
# comprobación. Los datos están en la MISMA ruta en los dos (el compose monta rutas absolutas).
[[ -f "$RAIZ/.desplegar.env" ]] && . "$RAIZ/.desplegar.env"
REMOTO="${CLIPSCOUT_REMOTO:-}"
if [[ -n "$REMOTO" ]]; then
  export DOCKER_HOST="ssh://$REMOTO"
  URL="http://${REMOTO#*@}:$(puerto)"
else
  URL="http://127.0.0.1:$(puerto)"
fi
en_destino() {  # ejecuta en el destino; la entrada estándar pasa tal cual
  if [[ -n "$REMOTO" ]]; then ssh -o BatchMode=yes "$REMOTO" "$(printf '%q ' "$@")"; else "$@"; fi
}

version_desplegada() {
  timeout 10 curl -fsS "$URL/api/crew/v1/status" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).version||"")}catch{console.log("")}})' ||
    true
}

volver() {
  if ! docker image inspect "$IMAGEN:anterior" >/dev/null 2>&1; then
    mal "No hay imagen $IMAGEN:anterior a la que volver."
    return 1
  fi
  echo "   Volviendo a $IMAGEN:anterior…"
  timeout 60 docker image tag "$IMAGEN:anterior" "$IMAGEN:latest"
  timeout 180 docker compose up -d --no-build
  ok "En marcha otra vez con la imagen anterior."
}

if [[ $VOLVER -eq 1 ]]; then
  paso "Volver a la versión anterior"
  volver
  exit $?
fi

# ── 1. Comprobaciones previas ───────────────────────────────────────────────
paso "1. Comprobaciones previas"
SUCIO="$(git status --porcelain | grep -vE '^\?\? node_modules/?$' || true)"
if [[ -n "$SUCIO" ]]; then
  echo "$SUCIO" | head -10 >&2
  no_se_despliega "El árbol tiene cambios sin commitear."
fi
ok "Árbol limpio"
RAMA="$(git rev-parse --abbrev-ref HEAD)"
[[ "$RAMA" == "main" ]] || no_se_despliega "Estás en «$RAMA»: se despliega solo desde main."
ok "En main ($(git rev-parse --short HEAD), versión $VERSION)"
RAIZ_DOCKER="$(timeout 20 docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)"
LIBRE_KB="$(en_destino df -Pk "$RAIZ_DOCKER" 2>/dev/null | awk 'NR==2 {print $4}')"
[[ -n "$LIBRE_KB" ]] || no_se_despliega "No se pudo medir el espacio libre de $RAIZ_DOCKER."
LIBRE_GB=$((LIBRE_KB / 1024 / 1024))
[[ $LIBRE_GB -ge $MIN_LIBRE_GB ]] || no_se_despliega "Solo quedan $LIBRE_GB GB en el disco de Docker ($RAIZ_DOCKER); hacen falta $MIN_LIBRE_GB."
ok "$LIBRE_GB GB libres en el disco de Docker"

# ── 2. Pruebas ──────────────────────────────────────────────────────────────
paso "2. Pruebas (unitarias, lint, formato, compose y recorridos de punta a punta)"
timeout 900 npm test >/tmp/clipscout-despliegue-test.log 2>&1 || { tail -30 /tmp/clipscout-despliegue-test.log >&2; no_se_despliega "Fallan las pruebas unitarias (registro: /tmp/clipscout-despliegue-test.log)."; }
ok "Pruebas unitarias"
timeout 300 npm run lint >/dev/null 2>&1 || no_se_despliega "Falla el lint (npm run lint)."
ok "Lint"
timeout 300 npm run format:check >/dev/null 2>&1 || no_se_despliega "Falla el formato (npm run format:check)."
ok "Formato"
# No hay paso de compilación en clipscout (sirve los ficheros tal cual): se valida el compose.
timeout 60 docker compose config -q || no_se_despliega "compose.yaml no es válido."
ok "compose.yaml"
timeout 600 e2e/correr || no_se_despliega "Fallan los recorridos de punta a punta (e2e/correr)."
ok "Recorridos de punta a punta"

FECHA="$(date +%Y%m%d-%H%M%S)"
# Recorrido ENTRE las cuatro apps (~/projects/clipgeist-pruebas), con el código de main de todas: una
# app puede pasar sus pruebas y romper a otra (conexiones, avisos, papelera común, exportaciones).
ENTRE_APPS="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../clipgeist-pruebas/correr"
if [ -x "$ENTRE_APPS" ]; then
  echo "-- recorrido entre las cuatro apps"
  timeout 1400 "$ENTRE_APPS" >/tmp/clipgeist-entre-apps.log 2>&1 \
    || { tail -25 /tmp/clipgeist-entre-apps.log; no_se_despliega "falla el recorrido entre apps (registro en /tmp/clipgeist-entre-apps.log)"; }
  echo "  ✓ recorrido entre apps"
else
  echo "  · sin recorrido entre apps (no está $ENTRE_APPS)"
fi

if [[ $SIMULAR -eq 1 ]]; then
  paso "3. Copia de seguridad de los datos"
  haria "mirar en $URL que no haya ninguna búsqueda en curso (GET /api/buscar/cola, con la clave)"
  haria "copiar los JSON y bases SQLite de $DATOS a $RESPALDOS/$FECHA-<versión desplegada>/ (SQLite con la API de backup de python3 + integrity_check) y dejar solo las 5 últimas"
  paso "4. Imagen"
  haria "docker image tag $IMAGEN:latest $IMAGEN:anterior && docker compose build"
  paso "5. Arranque"
  haria "docker compose up -d; esperar «healthy» (máx. 3 min) y que $URL/api/crew/v1/status diga $VERSION; si no, volver a $IMAGEN:anterior"
  paso "6. Comprobación en solo lectura"
  haria "e2e/tras-desplegar --url $URL --datos $DATOS --env $RAIZ/.env"
  paso "7. Limpieza"
  haria "docker builder prune -f --max-used-space 3GB && docker image prune -f"
  echo
  echo "Simulación terminada: se desplegaría $VERSION. No se ha tocado ni consultado nada de lo desplegado."
  exit 0
fi

# ── 3. Copia de seguridad ───────────────────────────────────────────────────
paso "3. Copia de seguridad de los datos (antes de tocar nada)"
# La clave de administración, sin imprimirla nunca: del .env (CLIPGEIST_CLAVE) o de crew.json.
CLAVE="$(
  { [[ -f .env ]] && grep -E '^\s*CLIPGEIST_CLAVE\s*=' .env | tail -1 | cut -d= -f2- | tr -d ' "'"'"; } || true
)"
if [[ -z "$CLAVE" ]]; then
  CLAVE="$(en_destino cat "$DATOS/crew.json" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).api_key||"")}catch{}})')"
fi
EN_CURSO="$(timeout 15 curl -fsS -H "X-Api-Key: $CLAVE" "$URL/api/buscar/cola" 2>/dev/null |
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).busquedas.filter(b=>b.estado!=="fin").length)}catch{console.log("?")}})' || echo "?")"
if [[ -z "$(version_desplegada)" ]]; then
  echo "   · no hay instancia respondiendo en $URL (primera vez o parada): nada que cortar"
else
  [[ "$EN_CURSO" == "0" ]] || no_se_despliega "Hay búsquedas en marcha o en cola ($EN_CURSO) o no se pudo saber: espera a que acaben."
  ok "Ninguna búsqueda en marcha"
fi
ANTES="$(version_desplegada)"
DESTINO="$RESPALDOS/$FECHA-${ANTES:-desconocida}"
en_destino mkdir -p "$DESTINO"
en_destino timeout 300 python3 - "$DATOS" "$DESTINO" <<'PY' || no_se_despliega "La copia de seguridad falló: no se toca nada."
import json, pathlib, shutil, sqlite3, sys
datos, destino = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
n = 0
for f in sorted(datos.rglob('*')):
    rel = f.relative_to(datos)
    if not f.is_file() or rel.parts[0] == 'respaldos-despliegue':
        continue
    dst = destino / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    if f.suffix in ('.db', '.sqlite', '.sqlite3'):
        origen = sqlite3.connect(f'file:{f}?mode=ro', uri=True)
        copia = sqlite3.connect(dst)
        origen.backup(copia)
        origen.close()
        estado = copia.execute('PRAGMA integrity_check').fetchone()[0]
        copia.close()
        if estado != 'ok':
            sys.exit(f'integrity_check de {rel}: {estado}')
    elif f.suffix == '.json':
        json.loads(f.read_text(encoding='utf-8'))  # que la copia sea de un JSON sano
        shutil.copy2(f, dst)
    else:
        continue
    n += 1
if n == 0:
    sys.exit('no había nada que copiar')
print(f'   {n} ficheros copiados')
PY
ok "Copia en $DESTINO"
# Solo las 5 últimas.
en_destino sh -c 'ls -1d "$1"/*/ 2>/dev/null | sort | head -n -5 | while read -r v; do rm -rf -- "$v"; done' _ "$RESPALDOS"
ok "Se conservan las 5 últimas copias"

# ── 4. Imagen ───────────────────────────────────────────────────────────────
paso "4. Imagen nueva (la actual queda como $IMAGEN:anterior)"
if docker image inspect "$IMAGEN:latest" >/dev/null 2>&1; then
  timeout 60 docker image tag "$IMAGEN:latest" "$IMAGEN:anterior"
  ok "$IMAGEN:anterior"
fi
timeout 1200 docker compose build || no_se_despliega "docker compose build falló (lo desplegado sigue como estaba)."
ok "Construida $IMAGEN:latest ($VERSION)"

# ── 5. Arranque ─────────────────────────────────────────────────────────────
paso "5. Arranque y salud"
timeout 180 docker compose up -d
ESTADO=""
for _ in $(seq 1 90); do
  ESTADO="$(docker inspect -f '{{.State.Health.Status}}' "$CONTENEDOR" 2>/dev/null || true)"
  [[ "$ESTADO" == "healthy" ]] && break
  sleep 2
done
NUEVA="$(version_desplegada)"
if [[ "$ESTADO" != "healthy" || "$NUEVA" != "$VERSION" ]]; then
  mal "No quedó sana (salud: ${ESTADO:-?}, versión: ${NUEVA:-?}, esperada $VERSION)."
  volver || true
  exit 1
fi
ok "healthy y en la versión $VERSION"

# ── 6. Comprobación posterior, en solo lectura ──────────────────────────────
paso "6. Comprobación en solo lectura contra la instancia desplegada"
DATOS_CLAVE="$DATOS"
if [[ -n "$REMOTO" ]]; then  # la clave vive en el destino: se trae solo crew.json a una carpeta temporal
  DATOS_CLAVE="$(mktemp -d -t clipscout-clave.XXXXXX)"
  trap 'rm -rf "$DATOS_CLAVE"' EXIT
  (umask 077; en_destino cat "$DATOS/crew.json" > "$DATOS_CLAVE/crew.json")
fi
if ! timeout 300 e2e/tras-desplegar --url "$URL" --datos "$DATOS_CLAVE" --env "$RAIZ/.env"; then
  mal "La comprobación tras desplegar falló. Si es grave: ./desplegar.sh --volver"
  exit 1
fi

# ── 7. Limpieza ─────────────────────────────────────────────────────────────
paso "7. Limpieza de Docker"
timeout 300 docker builder prune -f --max-used-space 3GB >/dev/null || mal "builder prune falló (no es grave)"
timeout 300 docker image prune -f >/dev/null || mal "image prune falló (no es grave)"
ok "Hecho"

echo
echo "clipscout $VERSION desplegado (antes ${ANTES:-?}). Copia de los datos: $DESTINO"
