import { Streamdown } from 'streamdown';
import 'streamdown/styles.css';

// 用 Streamdown 渲染 Markdown：流式时能解析“未写完的表格 / 代码块”，不会闪；
// 静态消息走 static 模式，内容不变就不重算。
export default function Markdown({ text, streaming }) {
  return (
    <div className="md">
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        parseIncompleteMarkdown
        className="md-stream"
        animated={false}
        controls={{ code: false, table: false, mermaid: false }}
      >
        {text}
      </Streamdown>
    </div>
  );
}