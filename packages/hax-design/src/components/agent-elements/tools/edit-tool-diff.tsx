import { MultiFileDiff } from "@pierre/diffs/react"

import type { FileContents } from "@pierre/diffs/react"
import type { CSSProperties } from "react"

export type EditToolDiffProps = {
  diffClassName: string
  diffCssVars?: CSSProperties
  diffUnsafeCss?: string
  newFile: FileContents
  oldFile: FileContents
  themeType: "light" | "dark"
}

export default function EditToolDiff({
  diffClassName,
  diffCssVars,
  diffUnsafeCss,
  newFile,
  oldFile,
  themeType,
}: EditToolDiffProps) {
  return (
    <MultiFileDiff
      key={themeType}
      oldFile={oldFile}
      newFile={newFile}
      className={diffClassName}
      style={diffCssVars}
      options={{
        theme: { dark: "github-dark", light: "github-light" },
        themeType,
        unsafeCSS: diffUnsafeCss,
        diffStyle: "unified",
        disableFileHeader: true,
      }}
    />
  )
}
