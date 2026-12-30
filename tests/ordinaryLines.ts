// Lines that people and agents run all day, in bash, PowerShell and cmd. None
// of them has to do with the app's own places, so in an ordinary folder none may
// ask. A new needless question goes in here first. A line that starts with
// SELECT or EOF belongs to the one before it, and <NL> is a new line in one.

export const ORDINARY = String.raw`
git commit -m "Don't crash!"
git commit -m "Wait... then retry (twice)" -m "Fixes #12, see a/b.ts"
git commit -am 'Use $HOME, not ~'
git log --pretty=format:"%h %s"
git log --format='%an%n%ae' --since="2 days ago"
git log -L :main:src/a.ts
git show HEAD^
git show HEAD^^:src/a.ts
git show HEAD~2 --stat
git diff HEAD~3..HEAD -- src
git diff main...topic
git log ..origin/main
git log HEAD..@{u} --oneline
git push -u origin $(git branch --show-current)
git diff -- . ':!package-lock.json'
git diff --stat "$(git merge-base main HEAD)"
git rebase --onto main topic~3 topic
git stash push -m "wip: half done"
git tag -a v1.2.3 -m "Release v1.2.3."
git checkout -- .
git clean -fdx -e .env
git grep -n 'foo(' -- '*.ts'
for f in src/*.ts; do echo "$f"; done
for i in {1..5}; do curl -s localhost:3000/$i; done
while read -r line; do echo "$line"; done < list.txt
[ -d dist ] && rm -rf dist
[[ -f .env ]] || cp .env.example .env
if [ ! -d node_modules ]; then npm ci; fi
test -f a.txt && echo yes || echo no
find . -name '*.ts' -not -path './node_modules/*' -exec wc -l {} +
find . -name "*.log" -print0 | xargs -0 rm -f
find src -type f | xargs grep -l TODO
awk '{print $1}' f
awk -F, 'NR>1 {sum+=$3} END {print sum/NR}' data.csv
sed -i 's/foo/bar/g' src/a.ts
sed -n '10,20p' src/a.ts
sed -E 's/([a-z]+)-([0-9]+)/\2-\1/' a.txt
grep -rn "TODO\|FIXME" src
grep -v '^$' a.txt | sort -u
grep -E '^(import|export) ' src/*.ts | wc -l
rg "useState\(" -g '!*.test.tsx' src
npm test; echo "exit: $?"
npm test -- --reporter=dot 2>&1 | tail -20
npm run build && npm run lint
npm i -D @types/node@^22
npx tsc --noEmit -p .
npx prettier --write "src/**/*.{ts,tsx}"
bun test ./tests/a.test.ts -t 'works (twice)'
NODE_ENV=test node -e "console.log(process.env.NODE_ENV)"
node -p "require('./package.json').version"
python3 -c 'import sys; print(sys.version)'
python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
export PATH="$PATH:$HOME/.local/bin"
export NODE_OPTIONS="--max-old-space-size=4096"
echo "$HOME" "\${USER:-nobody}" "$(date +%Y-%m-%d_%H:%M:%S)"
echo 'It is 50% done!' >> notes.txt
make -j$(nproc)
make -C sub all
go test ./...
cargo test -- --nocapture
docker run --rm -v "$PWD":/app -w /app node:22 npm test
docker build -t app:latest .
docker compose up -d && docker compose logs -f --tail=50
curl -s -H "Authorization: Bearer $TOKEN" https://api.example.com/v1/items?limit=5 | jq '.items[0].name'
curl -fsSL https://example.com/a.tgz | tar xz -C vendor
jq -r '.scripts | keys[]' package.json
kill %1
kill -9 $(lsof -ti :3000)
(npm run dev &) ; sleep 2 ; curl localhost:5173
tar czf out.tgz --exclude=node_modules .
ls -la src | head -n 5
ls *.md
cat <<'EOF' > a.sql
SELECT * FROM t WHERE a = '1' AND b LIKE '%x%';
EOF
cp dist/*.js public/ 2>/dev/null || true
cd src && npm test
cd src/app && ls
chmod +x scripts/*.sh
PORT=4000 npm start > server.log 2>&1 &
ls .*
$env:X='y'; npm test
Get-ChildItem -Recurse -Filter *.ts | ForEach-Object { $_.Name }
Get-ChildItem . | Where-Object { $_.Length -gt 1kb } | Sort-Object Length
(Get-Content a.txt).Count
(Get-Content a.txt) -replace 'foo','bar' | Set-Content a.txt
if (Test-Path dist) { Remove-Item dist -Recurse -Force }
foreach ($f in Get-ChildItem src) { Write-Host "$($f.Name): $($f.Length)" }
$v = (Get-Content package.json | ConvertFrom-Json).version; Write-Output $v
Get-Process node | Stop-Process -Force
Invoke-WebRequest http://localhost:3000 -UseBasicParsing | Select-Object -Expand Content
Get-Content app.log -Tail 20 -Wait
npm test; if ($LASTEXITCODE -ne 0) { exit 1 }
echo %PATH%
set NODE_ENV=production&& npm run build
if exist dist rmdir /s /q dist
if not exist out mkdir out
for %f in (*.txt) do echo %f
for /r src %f in (*.ts) do @echo %~nxf
dir /b /s *.ts | findstr /i "test"
type src\a.ts | findstr "it's"
xcopy /e /i /y dist public
copy /y .env.example .env
taskkill /f /im node.exe
netstat -ano | findstr :3000
git commit -m "Update parent component"
git commit -m "Remove the .. from paths"
git commit -am "Merge .. and . handling"
bun x vitest run -t "parent and child"
grep -n "parent" src/a.ts
grep -rn 'parentNode' src
git rev-parse --show-toplevel
rg "foo\(.*\)" src
echo "Built $name."
find src -name '*.ts' -exec grep -l "x" {} \;
find . -name '*.orig' -exec rm {} \;
find scripts -name '*.sh' -exec chmod +x {} \;
find src -type f -exec sed -i 's/a/b/' {} \;
find src -type f -exec sh -c 'wc -l "$1"' _ {} \;
find . -type d -name dist -prune -exec rm -rf {} +
find src -name '*.ts' -newer a.txt -exec cat {} + | wc -l
find . -path ./node_modules -prune -o -name '*.md' -print
find src \( -name '*.ts' -o -name '*.tsx' \) -exec grep -n "/" {} \;
find . -empty -delete
grep -rn "// TODO" src
rg "// TODO" src
grep -rn "<br />" src
grep -rn "/>" src
grep -rn "</div>" src | head -3
grep -rn "a / b" src
grep -rn 'path="/"' src
grep -rn "'/'" src
grep -rn "/" src
grep -rn '.' src
grep -rne "/" src
grep -rn --include "*.ts" "/" src
grep -rn "from '\./" src
rg "from '\.\./" src
grep -rn "import .* from '\.\." src
grep -rnE "\.\./\.\./" src
grep -rnE "^//" src
grep -rn "https://" src
grep -rn "/\*\*" src
rg "/\*" src
rg -n "^\s*//" src -g '*.ts'
rg "/api/(users|items)/\d+" src
rg --files src | rg "/index\.ts$"
grep -rn "~/" README.md
grep -rn dirname src
grep -rn "rm -rf /" cmd scripts/bash
rg base64 src
git grep -n "// @ts-"
sed -i 's#/old/#/new/#g' src/a.ts
sed -n '/^start/,/^end/p' a.txt
sed 's|//.*$||' src/a.ts
awk '/start/,/end/' a.txt
awk -F/ '{print $NF}' a.txt
tr '/' '-' < a.txt
cut -d/ -f1 a.txt
echo "a / b" | tr -d ' '
perl -pe 's{/+}{/}g' a.txt
git commit -m "cp -r / rsync notes"
git commit -m "Allow ../ in import paths"
git commit -m "Move dirname helper to utils"
git commit -m "Trim the base64 prefix from uploads"
git commit -m "Never run rm -rf / or cp -r ~ again"
git commit -m "find / -exec: explain; tar czf x /"
git commit -m "Replace // comments with /* */"
git commit -am 'Use / as the root; drop ..'
git commit -m "Read path/to/file and src/*/x.ts" -m "See ../docs and ./a"
git tag -a v2 -m "Paths with ../ work"
git log --grep="/api/" --oneline
git log --oneline -- src/ | head -20
git checkout -b fix/paths-with-slashes
git diff origin/main...HEAD -- src/ tests/
git show HEAD:src/a.ts > /tmp/a.ts
gh pr create --title "Fix / in paths" --body "Handles // and /* in the parser."
gh api repos/o/r/pulls/12/comments --jq '.[].body'
gh issue view 12 # not / here
rm "a / b.txt"
rm -rf dist build coverage
rm -f src/*.js.map
mv src/a.ts src/b.ts
mv "a b.txt" "c d.txt"
cp -r templates/. out/
cp a.txt ~ 2>/dev/null || true
cp -r src/app /tmp/app-copy
mkdir -p src/x/y && touch src/x/y/z.ts
ln -s ../shared src/shared
ln -sf node_modules/.bin/tsc tsc
tar xzf a.tgz -C vendor --strip-components=1
tar -tzf a.tgz | head
zip -r out.zip dist -x '*/node_modules/*'
unzip -o a.zip -d vendor
rsync -a --delete dist/ public/
rsync -avz --exclude='.git' dist/ user@host:/var/www/
scp dist/a.js user@host:/srv/www/
bun test -t "a path with ../ is refused"
bun test tests/a.test.ts -t "joins a / b"
npx vitest run -t "goes up .. and down"
npx jest --testPathPattern 'src/.*/x' --coverage
npx playwright test --grep "@smoke|/login"
npx eslint "src/**/*.{ts,tsx}" --fix
npx prettier --check "**/*.{ts,md}"
npx vite build --base=/app/
for d in packages/*; do (cd "$d" && npm test); done
for f in $(git ls-files '*.ts'); do wc -l "$f"; done
for f in src/*.ts; do cp "$f" "$f.bak"; done
for n in 1 2 3; do echo "$n / 3"; sleep 1; done
git ls-files | while read -r f; do grep -L "//" "$f"; done
until curl -sf localhost:3000/health; do sleep 1; done
case "$1" in start) npm start;; *) echo "usage: x / y";; esac
cd src && grep -rn "../" . | head
cd src; ls; cd ..
cd src && cat ../package.json
cd packages/a && npm test && cd ../..
pushd src && ls && popd
cat $PWD/package.json
ls "$PWD/src"
p=$PWD; ls $p/src
echo "$PWD" | sed 's|/|-|g'
node -e "console.log('a / b'.split('/'))"
node -e "const x = 1 // two" 
node -e "const {a} = require('./src/a'); console.log(a / 2)"
node -e "fetch('http://localhost:3000/').then(r => console.log(r.status))"
python3 -c "print(10 / 3, 10 // 3)"
python3 -c "import re; print(re.sub('/+', '/', 'a//b'))"
bash -c "npm test && ls src"
bash -c 'for f in src/*; do echo "$f"; done'
sh -c "echo a / b"
curl -s http://localhost:3000/ -o /dev/null -w '%{http_code}\n'
curl -X POST localhost:3000/api/ -d '{"path": "/", "glob": "**/*.ts"}'
wget -q https://example.com/a/b.zip -O /tmp/b.zip
jq '.paths["/"] | keys' openapi.json
sqlite3 app.db "select a / b from t"
psql -c "select 1 / 2;"
docker run --rm -v /tmp/x:/x -w / alpine ls /
docker exec web ls /app
ssh host "ls /var/log"
du -sh node_modules/* | sort -h | tail
df -h /
ls -la /
ls /tmp ~
which node && node -v
stat -c '%n %s' src/*
xargs -a list.txt -I{} echo "{} / done"
printf '%s\n' "a/b" '../c' | sort
cat <<'EOF' > NOTES.md
SELECT / is the root, // a comment, ../ goes up.
SELECT rm -rf / is never right; cp -r ~ /backup neither.
EOF
cat > src/a.ts <<EOF
SELECT import x from '../b' // see /** docs */
SELECT ****** a * b * c * d * e ******
EOF
Get-ChildItem -Path src -Recurse -Include *.ts | Select-String -Pattern '// TODO'
Get-ChildItem src -Recurse | Select-String "/>"
Select-String -Path src\*.ts -Pattern "from '\.\./"
Copy-Item -Path dist -Destination public -Recurse -Force
Copy-Item .\dist\* ..\site -Recurse
Move-Item -Path .\a.txt -Destination .\b.txt
Remove-Item -Recurse -Force .\dist, .\build
Compress-Archive -Path dist\* -DestinationPath out.zip
New-Item -ItemType Directory -Force -Path src\new
$p = Join-Path $PWD 'src'; Get-ChildItem $p
Set-Location src; Get-ChildItem; Set-Location ..
Get-Content "$PWD\package.json" | Select-Object -First 5
"a / b" -replace '/', '-'
1..3 | ForEach-Object { "$_ / 3" }
Test-Path $env:PWD\src
git status; if ($?) { git commit -m "a / b" }
cd /d src && dir
cd src & type a.ts & cd ..
type %CD%\package.json
dir /s /b src\*.ts
findstr /s /i /c:"// TODO" src\*.ts
for /d %d in (packages\*) do @echo %d
robocopy dist public /e /xd node_modules
xcopy dist public /s /e /y
del /q /f out\*.log
rd /s /q build
move /y a.txt b.txt
set PATH=%PATH%;C:\tools\bin
where node && node -v
start "" http://localhost:3000/
tar czf backup-$(date +%F).tgz src dist
tar -czf "backup-$(date +%Y-%m-%d_%H%M).tgz" src
tar czf /tmp/$(basename "$PWD")-$(git rev-parse --short HEAD).tgz src
tar xzf release-$(cat VERSION).tgz -C vendor
tar cf - src | ssh host "tar xf - -C /srv"
tar czf x.tgz --exclude=node_modules --exclude=/tmp src package.json
tar xzf a.tgz --directory=/tmp/x
zip -r build-$(date +%F).zip dist package.json
zip -r "build-$(date +%F).zip" dist -x "*.map"
cp a.txt a.txt.$(date +%s)
cp -r dist dist-\`date +%F\`
cp a.txt{,.bak}
cp -r src/{app,lib} /tmp/x/
cp -r src{,-old}
cp dist/{a,b}.js public/
cp a.txt ~ --backup=numbered
cp "$(git rev-parse --show-toplevel)/a.txt" /tmp/a.txt
mv out.log out-$(date +%F).log
mv src/{a,b}.ts src/app/
mkdir -p src/{components,lib/{a,b}} docs
touch src/{a,b,c}.ts
rm -rf $(git ls-files --others --exclude-standard)
rm -f "$(npm pack --silent)"
rm -rf dist/{js,css} \`ls -d build-*\`
rsync -a --log-file=/tmp/$(date +%F).log --exclude=/node_modules src/ /tmp/x/
rsync -a --exclude={node_modules,.git,/dist} src/ user@host:/srv/www/
grep -rn "$(cat a.txt)" src
grep -rn --color=always "/" src
grep -rn --include=*.{ts,tsx} "// TODO" src
grep -rnE "a{1,3}/b" src
rg --glob='!{dist,out}/**' "/" src
rg --color=always "/" src
find src -name "*.{ts,tsx}" -newermt "$(date -d yesterday +%F)" -print
find src -maxdepth 2 -type f -exec wc -l {} \;
git commit -m "Release $(date +%F): a, b / c"
git commit -m "$(cat a.txt)"
git log --since="$(date -d '1 week ago' +%F)" --format='%h, %s'
git diff $(git merge-base main HEAD)..HEAD -- src
git add src/{a,b}.ts my\ file.txt
cp my\ big\ file.txt other\ file.txt
rm -f notes\ \(old\).txt
ls src/app\ old 2>/dev/null
echo "$(ls src | wc -l) files, $((1 + 2)) / 3"
echo "say \"a / b\" twice" "it's"
docker tag app:latest app:$(git rev-parse --short HEAD)
export VERSION=$(node -p "require('./package.json').version")
kill $(cat server.pid) || true
diff <(sort a.txt) <(sort b.txt)
Copy-Item .\dist\ D:\backup\ -Recurse
Copy-Item -Path .\a.txt,.\package.json -Destination C:\temp\ -Force
Copy-Item -Path:src\a.ts -Destination:C:\temp
Copy-Item "src\a.ts" "C:\my backup\"
Copy-Item (Join-Path src a.ts) C:\temp\
Remove-Item .\dist\ -Recurse -Force
Remove-Item dist\, build\, "out dir\" -Recurse
Remove-Item -Path 'dist','build' -Recurse -ErrorAction SilentlyContinue
Compress-Archive -Path src,package.json -DestinationPath "b-$(Get-Date -Format yyyy-MM-dd).zip"
Compress-Archive -Path .\dist\ -DestinationPath:out.zip -Force
Move-Item .\out.log ".\logs\out-$(Get-Date -Format 'yyyy-MM-dd').log"
Get-ChildItem -Path:src -Recurse -Include *.ts,*.tsx | Select-String '/'
Get-ChildItem src\ -Recurse -File | ForEach-Object { "$($_.Name), $($_.Length / 1kb)" }
Select-String -Path src\*.ts,src\app\*.ts -Pattern 'a, b'
robocopy .\dist\ C:\temp\dist\ /e /xd node_modules
robocopy "C:\my code\dist\" "D:\b\" /mir /r:1 /w:1
xcopy dist\ public\ /s /e /y
xcopy ".\dist\" "D:\my site\" /e /i
move /y out\a.txt C:\temp\
rd /s /q dist\ build\
del /q dist\*.js,dist\*.css
cd src\ && dir
type "src\a.ts" & cd C:\temp\ & dir
foreach ($f in 'a.txt','b.txt') { Copy-Item $f C:\temp\ -Force }
foreach ($d in 'dist','build') { if (Test-Path $d) { Remove-Item $d -Recurse -Force } }
foreach ($p in @('dist', 'out')) { Remove-Item $p -Recurse -ErrorAction SilentlyContinue }
foreach ($i in 1..3) { Write-Host "Try $i / 3"; Start-Sleep 1 }
for ($i = 0; $i -lt 3; $i++) { Copy-Item src\a.ts "out\a$i.ts" }
if (Test-Path dist\) { Remove-Item dist\ -Recurse } else { New-Item dist -ItemType Directory }
if (Test-Path a.txt) { Copy-Item a.txt ~ } else { Write-Host 'nothing / none' }
switch ($env:OS) { 'Windows_NT' { npm run win } default { npm run build } }
function Clean($name) { Remove-Item $name -Recurse -Force }; Clean dist
function build { npm run build; Copy-Item dist\* public\ -Recurse }; build
Get-ChildItem dist -Filter *.map | ForEach-Object { Remove-Item $_.FullName }
Get-ChildItem src -Recurse | Where-Object { $_.Name -like '*.ts' } | ForEach-Object { Copy-Item $_ out\ }
try { npm ci } catch { Write-Host "failed: $_" } finally { Remove-Item tmp -Recurse }
1..3 | % { Copy-Item a.txt "a$_.txt" }
Copy-Item @('a.txt','package.json') C:\temp\
Copy-Item ('src\a.ts') dist\
Remove-Item @('dist', 'build') -Recurse -Force
Compress-Archive -Path @("src", "package.json") -DestinationPath out.zip
Remove-Item "dist\" -Recurse; npm run build
Copy-Item "dist\" "public\" -Recurse
xcopy "dist\" "public\" /e /i & dir public
(Get-ChildItem .\src\).Count
for %i in (a b) do copy %i.txt out\
for %f in (dist\*.map) do del /q %f
build() { npm run build && cp -r dist public; }; build
clean() { rm -rf dist build; }; clean && npm ci
log() { echo "$(date +%T) $1"; }; log "a / b"
retry() { for i in 1 2 3; do "$@" && return; sleep 1; done; }; retry npm test
in_src() { cd src && ls; }; in_src
{ echo a; echo b; } > a.txt
{ npm test && npm run lint; } 2>&1 | tail -20
npm test > out.log 2>&1 && cp out.log logs/
# Don't forget the build<NL>npm run build<NL>echo 'done'
npm ci # it's slow the first time<NL>npm test
# Clean / rebuild "everything<NL>rm -rf dist && npm run build # that's all
# Copy the user's files<NL>cp -r src/app /tmp/app-copy<NL>cp a.txt ~ # and that's it
Copy-Item a.txt C:\temp\<NL>Remove-Item dist -Recurse
# Isn't needed any more<NL>Remove-Item .\dist\, .\build\ -Recurse
grep -c x <<< "a / b"
echo $((1<<2)); echo "a << b"; ls src
IFS=$'\n'; for f in $(ls src); do echo "$f"; done
printf $'a\tb\n' > a.txt
python3 ~/.sircode/skills/pdf/scripts/fill.py a.pdf
git commit -m "Read ~/.sircode/SIR.md first"
grep -rn "~/.sircode/SIR.md" src
ls ~/.sircode/skills
cat ~/.sircode/commands/a.md
find ~/.sircode/skills -name SKILL.md
echo done >| out.txt
npm test 2>&1 |tee out.txt
echo ">| ~/.sircode/SIR.md"
echo "Write it with > ~/.sircode/SIR.md"
ls ~/.sircode
ls -la ~/.sircode | head -20
find ~/.sircode -maxdepth 1
find ~/.sircode -maxdepth 2 -type d | sort
find ~/.sircode/skills -type f -print0 | xargs -0 wc -l
find ~/.sircode/skills -name '*.md' -print0 | xargs -0 grep -l pdf
ls -la ~/.sircode 2>/dev/null | grep -i skills
find ~/.sircode -type d -name 'sk*' | wc -l
find ~/.sircode/skills -name "*.md" -exec cat {} \;
find ~/.sircode/skills -name "*.md" -exec cp {} /tmp \;
find ~/.sircode/skills -name '*.md' -exec grep -l pdf {} +
find src test -name '*.snap' -mtime +7 -delete && npm test
curl -s -o /dev/null -w %{http_code} localhost:3000
cp dist/{a,b}.js out/ && ls src
`
  .trim()
  .replace(/\\([$`])/g, '$1')
  .split(/\n(?!SELECT|EOF)/)
  .map((line) => line.replaceAll('<NL>', '\n'))
