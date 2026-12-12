import React, { useMemo } from 'react';
import { renderRichHtmlWithMath } from '../lib/mathRender.ts';

interface MathHtmlProps {
  html?: string | null;
  className?: string;
}

export const MathHtml: React.FC<MathHtmlProps> = ({ html, className = '' }) => {
  const rendered = useMemo(() => renderRichHtmlWithMath(html), [html]);
  if (!rendered) return null;

  return (
    <div
      className={`ec-math-content break-words ${className}`}
      dangerouslySetInnerHTML={{ __html: rendered }}
    />
  );
};
