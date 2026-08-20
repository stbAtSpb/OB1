# Notes techniques — Blobs propriétaires & firmware (guacamole)

> Notes de travail pour le glyphe de build LineageOS OnePlus 7 Pro.
> Complète `rapport-faisabilite.md`. Statut : draft.

## 1. Comment les blobs constructeurs sont « compilés »

Point clé : **les blobs vendor ne sont jamais compilés pendant le build.** Ils sont
compilés en amont par Qualcomm/OnePlus avec leurs sources et toolchains privés. Le build
ne fait que les *intégrer* et *résoudre leurs dépendances*.

Chaîne complète :

1. **Extraction** — `device/oneplus/guacamole/proprietary-files.txt` liste les binaires
   requis (`.so`, HALs, APKs, firmwares). `extract-files.sh` (via `extract_utils`) les copie
   depuis un device `adb` ou depuis le payload d'un zip officiel vers
   `vendor/oneplus/guacamole/`. → extraire depuis un zip **de la même version** (risque R5).
2. **Déclaration en prebuilts** — le tooling génère des `Android.bp`/`Android.mk` déclarant
   chaque blob comme module prebuilt (`cc_prebuilt_library_shared` pour une `.so`). Soong le
   traite comme un module ordinaire ; son étape « compilation » est une simple copie.
3. **Résolution des dépendances** — pas par un compilateur, mais par :
   - le **graphe de build** (Soong place chaque blob au bon endroit dans l'image `vendor`) ;
   - le **linker dynamique** au runtime, via les entrées `DT_NEEDED` de l'ELF.
   Optionnellement `check_elf_files` vérifie au build que chaque `DT_NEEDED` est présent.
   Une dépendance manquante ne casse pas le build → elle fait planter le service au boot.
4. **Shims & patching** quand un blob attend un symbole disparu de l'AOSP moderne :
   - **shim** = petite lib écrite par le mainteneur, **compilée from source**, qui ré-exporte
     les symboles manquants ; injectée via `shared_libs`/`LOCAL_SHARED_LIBRARIES`. C'est la
     seule chose « compilée » dans l'affaire.
   - **patching binaire** = `extract_utils` modifie le blob à l'extraction (soname, chaînes,
     redirection vers un shim ; `patchelf` ou remplacements hex).
5. **Frontière ABI (Treble)** — les blobs vivent dans `vendor`, parlent au framework via
   HIDL/AIDL versionnés, liés contre le VNDK (ABI stable). D'où la possibilité de recompiler
   tout le framework (LOS 23.2 / Android 16) au-dessus de blobs plus anciens.

**Fermeture transitive** : le travail du mainteneur = garantir que `proprietary-files.txt`
contient chaque blob **plus** ses dépendances, récursivement.

## 2. Désassemblage des `.so` — capacités de l'environnement

Vérifié dans la session :
- `objdump` GNU (binutils 2.42) = **x86 only**, inutilisable sur AArch64.
- `llvm-objdump` / `llvm-readelf` (LLVM 18) = backend **AArch64 présent** → OK pour les blobs
  Snapdragon 855.
- `readelf`, `nm`, `strings` présents. `capstone` **absent** (Python).

Analyse utile au projet (mitigation R5) :
- `llvm-readelf -d blob.so` → `DT_NEEDED`, soname.
- `nm -D blob.so` → symboles importés/exportés, versions.
- `llvm-objdump -d blob.so` → désassemblage AArch64 (blobs strippés : pas de noms internes).

Portée : cibler une fonction / un chemin de crash = OK. « Décompiler » un HAL entier = projet
de rétro-ingénierie, hors scope. On documente les **conclusions** (dépendances, shims requis),
pas le code désassemblé (interopérabilité, pas de redistribution).

## 3. Firmware — désassemblable ou non

« Firmware » = plusieurs images pour des processeurs différents du SoC :

| Image | Cible | ISA | Désassemblable ici ? |
|---|---|---|---|
| `modem` (MPSS), `adsp`, `cdsp`, `slpi`, `venus` | DSP | **Hexagon (QDSP6)** | **Non** — backend Hexagon absent de LLVM 18 |
| `abl`, `xbl` | cœurs ARM | AArch64 | Oui, après dépaquetage du conteneur MBN |
| `tz`, `hyp`, `keymaster` | TrustZone | ARM | Partiel — souvent chiffré, toujours signé |
| `a630_*.fw` | GPU Adreno | microcode | Non pertinent |

- Les images Hexagon (le gros du firmware) : il faudrait IDA/Ghidra + module Hexagon, ou le
  SDK Hexagon Qualcomm. Absents ici.
- Les images ARM : conteneur **MBN/ELF-SBL** propriétaire à parser avant de désassembler.
  Utile en recherche sécu/bootloader, **pas pour le build**.

**Pour le glyphe, aucune importance** : le firmware ne se compile pas, ne se lie pas, ne se
patche pas (Secure Boot / signature Qualcomm). On le fournit à la **bonne version** — c'est
tout le sens de l'exigence « firmware OxygenOS Android 12 minimum » (risque R6).

## 4. À intégrer au glyphe

- Étape « audit ELF des blobs extraits » : script `readelf`/`nm` qui vérifie la fermeture des
  `DT_NEEDED` sur tout `vendor/oneplus/guacamole` avant flash → attrape R5 en amont.
- Ne jamais toucher au firmware ; seule la version compte.
