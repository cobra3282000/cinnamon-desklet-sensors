# Maintainer: Darren Clift <cobra3282000@live.com>

pkgname=cinnamon-desklet-sensors
pkgver=1.2
pkgrel=1
pkgdesc="Cinnamon desklet to monitor temperatures, fans, voltages, power, CPU/memory usage and NVIDIA GPUs with configurable readings and status bars"
arch=('any')
license=('MIT')
depends=('cinnamon')
optdepends=('nvidia-utils: NVIDIA GPU readings via nvidia-smi')
source=()
sha256sums=()

_uuid="sensors@darren"
_desklet_dir="/usr/share/cinnamon/desklets/${_uuid}"

package() {
    install -dm755 "${pkgdir}${_desklet_dir}"

    for f in desklet.js metadata.json settings-schema.json stylesheet.css; do
        install -Dm644 "${startdir}/${_uuid}/${f}" "${pkgdir}${_desklet_dir}/${f}"
    done

    install -Dm644 "${startdir}/LICENSE" "${pkgdir}/usr/share/licenses/${pkgname}/LICENSE"

    install -Dm644 "${startdir}/udev/99-rapl-readable.rules" \
        "${pkgdir}/usr/lib/udev/rules.d/99-rapl-readable.rules"
}
