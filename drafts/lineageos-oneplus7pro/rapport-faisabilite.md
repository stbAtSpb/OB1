# Étude de faisabilité — Build LineageOS from source pour OnePlus 7 Pro (`guacamole`)

> **Statut : draft** — phase d'étude préalable au « glyphe » (recette de build reproductible).
> Date : 2026-08-20 · Cible : LineageOS 23.2 (Android 16) · Machine de build : PC portable

---

## 1. Verdict synthétique

**Le projet est faisable et le risque côté téléphone est faible.** Le `guacamole` est toujours
officiellement supporté (nightlies actives, LineageOS 23.2 du 10 août 2026, mainteneurs
LuK1337 et Tortel) et un outil de récupération MSM existe pour ce modèle, ce qui rend un
brick définitif très improbable.

**Le risque principal est entièrement du côté du PC portable.** Un build AOSP moderne est
dimensionné pour une workstation : le wiki LineageOS recommande **64 Go de RAM** et
**~400 Go de disque libre** pour les branches récentes (lineage-21+). Le go/no-go dépend
donc des specs exactes du portable — voir la matrice de scénarios (§5).

## 2. État du support device (août 2026)

| Élément | État |
|---|---|
| Support officiel | ✅ Actif — LineageOS 23.2 (Android 16), nightly du 10/08/2026 (~1,08 Gio) |
| Mainteneurs | LuK1337, Tortel |
| Modèles couverts | GM1910, GM1911, GM1913, GM1917 (build unique pour toutes les variantes) |
| Type de partitionnement | A/B (seamless updates), recovery dans la partition `boot` |
| Firmware requis | OxygenOS basé **Android 12** minimum avant installation |
| Méthode d'installation | Fastboot (style Nexus) + boot stack (`dtbo`, `vbmeta`) avant recovery |
| Filet de sécurité | MSM Download Tool disponible pour OP7 Pro (unbrick EDL) |

## 3. Prérequis du build (wiki LineageOS, branches récentes)

- **OS** : Linux 64-bit natif (Ubuntu LTS recommandé). WSL2/macOS possibles mais sources
  fréquentes d'échecs (casse du système de fichiers, RAM partagée, outils manquants).
- **RAM** : 64 Go recommandé pour lineage-21+. 32 Go passe avec zram + swap généreux et un
  parallélisme réduit. 16 Go est en zone rouge (OOM quasi garanti sur `metalava`/liens LTO).
- **Disque** : ~400 Go libres sur SSD, + 25–50 Go si ccache activé (recommandé pour les
  rebuilds). Un HDD multiplie fortement la durée.
- **Réseau** : synchro initiale des sources ≈ 130–200 Go de téléchargement.
- **Temps** : sync 2–8 h ; premier build complet 6–24 h+ sur un portable (thermique incluse).

## 4. Matrice des risques

| # | Risque | Probabilité | Impact | Mitigation |
|---|---|---|---|---|
| R1 | RAM insuffisante → OOM pendant le build (soong, metalava, éditions de liens) | Élevée si < 32 Go | Build échoue à mi-parcours | zram + swap 64 Go sur SSD, `-j` réduit (ex. `m -j4`), fermer tout le reste |
| R2 | Espace disque insuffisant (échec tardif, après des heures) | Élevée sur SSD 512 Go | Perte de temps majeure | SSD externe NVMe/USB 3.1+, `repo sync -c --no-clone-bundle`, ccache désactivé si disque juste |
| R3 | Throttling thermique / build interminable sur portable | Moyenne | Durées ×2–3, instabilité | Alimentation secteur, surélévation/ventilation, builds de nuit, ccache pour les itérations |
| R4 | Échecs de `repo sync` (réseau, quotas) | Moyenne | Retards | `repo sync -j4 --fail-fast=false`, relances ; connexion filaire si possible |
| R5 | Blobs propriétaires mal extraits → build KO ou ROM qui ne boote pas | Moyenne | Diagnostic pénible | Extraire depuis le payload d'un zip officiel **de la même version** (`extract-files` sur l'ota), pas d'un device dans un état divergent |
| R6 | Firmware du téléphone < Android 12 → bootloop après flash | Faible–moyenne | Device inutilisable jusqu'à correction | Vérifier/mettre à jour le firmware OOS avant l'installation |
| R7 | Brick pendant le flash (coupure, mauvaise image) | Faible | Récupérable | MSM Download Tool en secours ; ne flasher que des images vérifiées ; batterie chargée |
| R8 | Perte des données du téléphone (déverrouillage bootloader = wipe) | **Certaine** | Données perdues si pas de backup | Backup complet **avant** `fastboot oem unlock` |
| R9 | Environnement non-Linux-natif (WSL2, macOS) | Élevée si utilisé | Échecs difficiles à diagnostiquer | Linux natif (dual-boot ou distro principale) fortement recommandé |

## 5. Scénarios go/no-go selon le portable

| Config du portable | Pronostic | Lecture |
|---|---|---|
| ≥ 64 Go RAM, ≥ 1 To SSD, Linux natif | **~90 %** | Go franc. Le build est surtout une question de patience. |
| 32 Go RAM, 512 Go + SSD externe, Linux natif | **~70 %** | Go avec réglages (zram, `-j` réduit, pas de ccache interne). |
| 16 Go RAM | **< 40 %** | No-go en l'état. Alternatives : build sur machine distante (cloud/desktop), ou nightlies officielles si le but n'est pas la personnalisation. |

**Question clé à trancher avant d'écrire le glyphe** : si l'objectif final est simplement
d'avoir LineageOS sur le téléphone, les nightlies officielles suffisent (risque quasi nul).
Le build from source ne se justifie que pour la personnalisation, le kernel custom ou
l'apprentissage — c'est ce qui fixe le niveau de risque acceptable.

## 6. Pipeline prévu pour le glyphe (étape suivante)

1. **Étape 0 — inventaire** : RAM, disque libre, OS du portable → décision go/no-go (§5).
2. Installation des dépendances de build + `repo`.
3. `repo init -u https://github.com/LineageOS/android.git -b lineage-23.2` puis `repo sync`.
4. `source build/envsetup.sh && breakfast guacamole`.
5. Extraction des blobs propriétaires (depuis le zip officiel correspondant).
6. `brunch guacamole` → `lineage-23.2-*-UNOFFICIAL-guacamole.zip`.
7. Préparation du téléphone : backup → firmware OOS 12 → unlock → boot stack → recovery → sideload.
8. Filet de sécurité documenté : MSM Download Tool + images de restauration.

## Sources

- [Builds officiels guacamole — download.lineageos.org](https://download.lineageos.org/devices/guacamole)
- [Wiki LineageOS — page device guacamole](https://wiki.lineageos.org/devices/guacamole/)
- [Wiki LineageOS — guide de build guacamole](https://wiki.lineageos.org/devices/guacamole/build/variant1/)
- [Données device (dépôt lineage_wiki)](https://github.com/LineageOS/lineage_wiki)
