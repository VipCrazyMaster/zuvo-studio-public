# Build the portable PowerPoint companion with the product's WebView2 runtime.
param([Parameter(Mandatory)][string]$OutputDir,[Parameter(Mandatory)][string]$ToolsDir)
$ErrorActionPreference='Stop'
$dir=[IO.Path]::GetFullPath($OutputDir)
New-Item -ItemType Directory -Path $dir -Force|Out-Null
$web=Join-Path $ToolsDir 'webview'
$net=Join-Path $web 'lib\net462'
$compiler=Join-Path $ToolsDir 'roslyn\tasks\net472\csc.exe'
$root=(Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
foreach($file in @("$net\Microsoft.Web.WebView2.Core.dll","$net\Microsoft.Web.WebView2.WinForms.dll","$web\runtimes\win-x64\native\WebView2Loader.dll")){
  Copy-Item -LiteralPath $file -Destination $dir -Force
}
Copy-Item -LiteralPath "$web\LICENSE.txt" -Destination "$dir\LICENSE-WebView2.txt" -Force
Copy-Item -LiteralPath "$web\NOTICE.txt" -Destination "$dir\NOTICE-WebView2.txt" -Force
Push-Location -LiteralPath $root
try{
  & node.exe --input-type=module -e "import fs from 'node:fs';import {scenarioRuntime} from './studio/scenario.js';import {probe} from './src/export/interaction.js';fs.writeFileSync(process.argv[1]+'/runtime.js',scenarioRuntime());fs.writeFileSync(process.argv[1]+'/probe.js',probe);" $dir
  if($LASTEXITCODE){throw 'Cannot assemble the trusted interaction runtime'}
  & $compiler /nologo /target:winexe /optimize+ /platform:x64 /utf8output /codepage:65001 /out:"$dir\ZuvoPlayer.exe" /win32manifest:"$PSScriptRoot\studio.manifest" /r:"$net\Microsoft.Web.WebView2.Core.dll" /r:"$net\Microsoft.Web.WebView2.WinForms.dll" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Web.Extensions.dll /r:Microsoft.CSharp.dll "/resource:$dir\runtime.js,runtime.js" "/resource:$dir\probe.js,probe.js" "$PSScriptRoot\InteractionPlayer.cs"
  if($LASTEXITCODE){throw 'Interactive player build failed'}
}finally{Pop-Location}
