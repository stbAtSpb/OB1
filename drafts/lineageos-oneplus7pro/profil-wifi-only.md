# Profil « WiFi-only » — désactiver le cellulaire (2G/4G) et garder le WiFi

> Variante optionnelle du glyphe de build. Statut : draft, à valider une fois les sources
> et le device tree guacamole synchronisés.

## Lever le malentendu

« Désactiver le modem avec un shim pour builder le noyau du firmware » mélange trois objets
distincts :

- **Shim** = lib userspace (`.so`) comblant un symbole manquant d'un autre `.so`. Aucune prise
  sur le modem. **Mauvais outil ici.**
- **Firmware modem** (`modem.img`, MPSS) = binaire Hexagon signé sur un **processeur séparé**.
  Pas de « noyau » à compiler ; on le charge, ou pas.
- **Noyau Linux** = celui-là, on le compile (kernel du device tree LineageOS). C'est **le**
  point de contrôle.

Donc on ne « désactive pas le modem avec un shim » : on **empêche le système de démarrer et
d'utiliser le modem**, à un ou plusieurs étages.

## Pourquoi c'est faisable proprement

WiFi/BT = puce de connectivité **séparée** (combo WCN, firmware WLAN propre).
Cellulaire = modem **MPSS** intégré au Snapdragon 855. Sous-systèmes **indépendants** →
couper le modem ne casse pas le WiFi.

## Les étages de désactivation (du plus simple au plus radical)

| # | Étage | Action | Réversible |
|---|---|---|---|
| 1 | **Framework** | Retirer la feature `android.hardware.telephony` (permissions XML / `device.mk`). Le framework ne démarre ni l'app Téléphone ni la pile RIL. Approche « data-only / WiFi-only » standard. | Oui, sans rebuild binaire |
| 2 | **Vendor / HAL** | Retirer la HAL radio (RIL) de `proprietary-files.txt` + les services `init.*.rc` qui lancent `rild`/`qcrild`. Sans service RIL, la pile cellulaire ne s'initialise pas. | Via rebuild |
| 3 | **Noyau** | Ne pas compiler/charger les pilotes AP↔MPSS : QMI, IPA, `rmnet`, `ipc_router`, remoteproc Q6 du modem. Si le remoteproc MPSS est off, **le firmware modem n'est jamais chargé** — c'est ça, concrètement, « désactiver le firmware ». | Via defconfig/DT |
| 4 | **Image firmware** | Ne pas flasher `modem.img`. ⚠️ Une image absente + pilotes encore actifs = **kernel panic au boot**. Doit être cohérent avec l'étage 3. | — |

## Recommandation

Combiner **étage 1** (retirer la feature telephony) + **étage 3** (désactiver remoteproc/QMI du
modem dans le kernel), WLAN intact. Reproductible, entièrement dans le device tree + kernel que
LineageOS compile déjà. **Aucun shim, aucune modif de binaire signé** (de toute façon
impossible sur le firmware — Secure Boot).

## Garde-fous

- **Urgence & localisation** : couper le modem enlève le positionnement cellulaire et l'A-GPS
  assisté réseau (qui passe par le modem). Le GPS matériel reste, mais premier fix plus lent.
- **Stabilité du boot** : kernel et images doivent être cohérents sinon bootloop. Avoir le
  **MSM Download Tool** prêt (R7) ; tester par `fastboot boot` (temporaire) avant de sceller.

## Prochaine étape

À transformer en checklist précise (lignes du device tree à retirer, symboles kernel à
désactiver, étape de vérification) **une fois les sources synchronisées** — c'est de la config
de build, pas de l'analyse binaire.
