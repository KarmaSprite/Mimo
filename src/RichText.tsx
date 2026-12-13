import { TaskItem, TaskList } from '@tiptap/extension-list';
import { EditorContent, useEditor, useEditorState, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Heading2, List, ListChecks, ListOrdered, Redo2, Undo2 } from 'lucide-react';
import { type ReactNode } from 'react';

const extensions = [
  StarterKit.configure({
    blockquote: false, code: false, codeBlock: false, heading: { levels: [2, 3] },
    horizontalRule: false, link: false, underline: false,
  }),
  TaskList,
  TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => `清单项 ${node.textContent || '空白'}` } }),
];

function Tool({ name, icon, onClick, active, disabled }: {
  name: string;
  icon: ReactNode;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="icon-button" aria-label={name} title={name} aria-pressed={active} disabled={disabled}
      onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      {icon}
    </button>
  );
}

export function RichText({ initialBody, editable, onUpdate, onFiles, onMaterial, onComposition }: {
  initialBody: JSONContent;
  editable: boolean;
  onUpdate: (body: JSONContent, plain: string) => void;
  onFiles: (files: File[]) => void;
  onMaterial?: () => void;
  onComposition?: (composing: boolean) => void;
}) {
  const editor = useEditor({
    content: initialBody,
    editable,
    extensions,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': '备忘正文', 'aria-multiline': 'true', spellcheck: 'false' },
      transformPastedHTML: () => '',
      handleDOMEvents: {
        paste(view, event) {
          if (!view.editable || !event.clipboardData) return false;
          event.preventDefault();
          const files = Array.from(event.clipboardData.files);
          if (files.length) onFiles(files);
          else {
            const text = event.clipboardData.getData('text/plain');
            if (text) onMaterial?.();
            if (text) view.pasteText(text, event);
          }
          return true;
        },
      },
    },
    onUpdate: ({ editor: current }) => onUpdate(current.getJSON(), current.getText({ blockSeparator: '\n' })),
  });

  const selection = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive('bold'), heading: current.isActive('heading', { level: 2 }),
      bullet: current.isActive('bulletList'), ordered: current.isActive('orderedList'), task: current.isActive('taskList'),
      canUndo: current.can().undo(), canRedo: current.can().redo(),
    }),
  });

  return (
    <div className="rich-editor">
      {editable && (
        <div className="format-bar" aria-label="正文格式">
          <Tool name="加粗" icon={<Bold size={16} />} active={selection?.bold} onClick={() => editor?.chain().focus().toggleBold().run()} />
          <Tool name="小标题" icon={<Heading2 size={17} />} active={selection?.heading} onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()} />
          <span className="format-divider" aria-hidden="true" />
          <Tool name="无序列表" icon={<List size={18} />} active={selection?.bullet} onClick={() => editor?.chain().focus().toggleBulletList().run()} />
          <Tool name="编号列表" icon={<ListOrdered size={18} />} active={selection?.ordered} onClick={() => editor?.chain().focus().toggleOrderedList().run()} />
          <Tool name="清单" icon={<ListChecks size={18} />} active={selection?.task} onClick={() => editor?.chain().focus().toggleTaskList().run()} />
          <span className="format-divider" aria-hidden="true" />
          <Tool name="撤销" icon={<Undo2 size={17} />} disabled={!selection?.canUndo} onClick={() => editor?.chain().focus().undo().run()} />
          <Tool name="重做" icon={<Redo2 size={17} />} disabled={!selection?.canRedo} onClick={() => editor?.chain().focus().redo().run()} />
        </div>
      )}
      <EditorContent editor={editor} className="article-content"
        onCompositionStart={() => onComposition?.(true)} onCompositionEnd={() => onComposition?.(false)} />
    </div>
  );
}
