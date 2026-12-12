#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# Read metadata from package.json (no jq/node dependency)
NAME=$(grep '"name"' package.json | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
DISPLAY_NAME=$(grep '"displayName"' package.json | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
DESCRIPTION=$(grep '"description"' package.json | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
VERSION=$(grep '"version"' package.json | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')
PUBLISHER=$(grep '"publisher"' package.json | head -1 | sed 's/.*: *"\([^"]*\)".*/\1/')

VSIX_FILE="${NAME}-${VERSION}.vsix"
WORK_DIR=$(mktemp -d)
EXTENSION_DIR="${WORK_DIR}/extension"

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

mkdir -p "$EXTENSION_DIR"

# Copy extension files (auto-detect all .js/.json at root + subdirectories)
cp *.js *.json "$EXTENSION_DIR/"
cp -r providers core adapters "$EXTENSION_DIR/"
[ -f README.md ] && cp README.md "$EXTENSION_DIR/"
[ -f INSTALL.md ] && cp INSTALL.md "$EXTENSION_DIR/"
[ -f LICENSE ] && cp LICENSE "$EXTENSION_DIR/"

# Generate [Content_Types].xml
cat > "${WORK_DIR}/[Content_Types].xml" << 'XMLEOF'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json"/>
  <Default Extension=".js" ContentType="application/javascript"/>
  <Default Extension=".md" ContentType="text/markdown"/>
  <Default Extension=".vsixmanifest" ContentType="text/xml"/>
</Types>
XMLEOF

# Generate extension.vsixmanifest
cat > "${WORK_DIR}/extension.vsixmanifest" << XMLEOF
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${NAME}" Version="${VERSION}" Publisher="${PUBLISHER}"/>
    <DisplayName>${DISPLAY_NAME}</DisplayName>
    <Description xml:space="preserve">${DESCRIPTION}</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.60.0"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value=""/>
    </Properties>
    <Categories>Programming Languages</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
  </Assets>
</PackageManifest>
XMLEOF

# Build VSIX (ZIP) using Python
python3 -c "
import zipfile, os, sys

vsix_path = sys.argv[1]
work_dir = sys.argv[2]

with zipfile.ZipFile(vsix_path, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(work_dir):
        for f in sorted(files):
            full = os.path.join(root, f)
            arc = os.path.relpath(full, work_dir)
            zf.write(full, arc)
" "${SCRIPT_DIR}/${VSIX_FILE}" "$WORK_DIR"

echo "Created: ${SCRIPT_DIR}/${VSIX_FILE}"
