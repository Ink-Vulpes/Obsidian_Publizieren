-- Pandoc filter for note exports: the site renders TeX as MathJax spans
-- (`span.math.inline` / `span.math.display` with \( \) / \[ \] delimiters),
-- which pandoc's HTML reader keeps as plain text. Turn them into real math.

local function strip_delimiters(tex, open, close)
  tex = tex:gsub('^%s+', ''):gsub('%s+$', '')
  if tex:sub(1, #open) == open and tex:sub(-#close) == close then
    tex = tex:sub(#open + 1, -#close - 1):gsub('^%s+', ''):gsub('%s+$', '')
  end
  return tex
end

function Span(el)
  if not el.classes:includes('math') then
    return nil
  end
  local tex = pandoc.utils.stringify(el.content)
  if el.classes:includes('display') then
    return pandoc.Math('DisplayMath', strip_delimiters(tex, '\\[', '\\]'))
  end
  return pandoc.Math('InlineMath', strip_delimiters(tex, '\\(', '\\)'))
end
