// The Homebrew cask and the AUR package for a release, from its files:
//   node scripts/packages.js 0.4.0 DIR_WITH_THE_FILES
// writes maeve.rb and PKGBUILD there. The release workflow attaches them to the release.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const [version, dir] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version || "") || !dir) throw new Error("usage: node scripts/packages.js VERSION DIR");
const repo = "https://github.com/cjfuller0/maeve";
const about = "A terminal for running many coding agents side by side";
const sha = (f) => (fs.existsSync(path.join(dir, f)) ? crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, f))).digest("hex") : null);
const need = (f) => sha(f) || (() => { throw new Error(`${f} is missing in ${dir}`); })();

fs.writeFileSync(path.join(dir, "maeve.rb"), `cask "maeve" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${need("Maeve-mac-arm64.zip")}",
         intel: "${need("Maeve-mac-x64.zip")}"

  url "${repo}/releases/download/v#{version}/Maeve-mac-#{arch}.zip"
  name "Maeve"
  desc "${about.replace(/^A t/, "T")}"
  homepage "${repo}"

  app "Maeve.app"
  binary "#{appdir}/Maeve.app/Contents/Resources/app.asar.unpacked/src/cli/launcher.sh", target: "maeve"
end
`);

const arm = sha("Maeve-linux-arm64.tar.gz");
fs.writeFileSync(path.join(dir, "PKGBUILD"), `pkgname=maeve-bin
pkgver=${version}
pkgrel=1
pkgdesc="${about}"
arch=(x86_64${arm ? " aarch64" : ""})
url="${repo}"
license=(MIT)
depends=(alsa-lib gtk3 libnotify libxss libxtst nss xdg-utils)
optdepends=("git: branches, worktrees and reviews" "github-cli: pull requests and CI")
provides=(maeve)
conflicts=(maeve)
options=(!strip)
source_x86_64=("maeve-x64-$pkgver.tar.gz::$url/releases/download/v$pkgver/Maeve-linux-x64.tar.gz")
sha256sums_x86_64=(${need("Maeve-linux-x64.tar.gz")})
${arm ? `source_aarch64=("maeve-arm64-$pkgver.tar.gz::$url/releases/download/v$pkgver/Maeve-linux-arm64.tar.gz")
sha256sums_aarch64=(${arm})
` : ""}
package() {
  install -d "$pkgdir/opt" "$pkgdir/usr/share/licenses/$pkgname"
  cp -a "$srcdir"/Maeve-linux-* "$pkgdir/opt/maeve"
  chmod -R u=rwX,go=rX "$pkgdir/opt/maeve"
  local unpacked=/opt/maeve/resources/app.asar.unpacked
  install -d "$pkgdir/usr/bin" "$pkgdir/usr/share/applications"
  ln -s "$unpacked/src/cli/launcher.sh" "$pkgdir/usr/bin/maeve"
  install -m644 "$pkgdir$unpacked/LICENSE" "$pkgdir/usr/share/licenses/$pkgname/LICENSE"
  printf '%s\\n' '[Desktop Entry]' Type=Application Name=Maeve 'Comment=${about}' \\
    'Exec=/opt/maeve/maeve --ozone-platform=x11' "Icon=$unpacked/icons/maeve.png" Terminal=false \\
    'Categories=Development;TerminalEmulator;' StartupWMClass=Maeve > "$pkgdir/usr/share/applications/maeve.desktop"
}
`);
