import React, { useEffect, useState } from 'react';

const DOCS = [
  { file: 'methodology.md', label: 'Khung lý thuyết & công thức' },
  { file: 'thresholds.md', label: 'Biện giải từng ngưỡng cảnh báo' },
  { file: 'validation_protocol.md', label: 'Giao thức kiểm chứng ngoài mẫu' },
  { file: 'limitations.md', label: 'Giới hạn & sử dụng có trách nhiệm' },
  { file: 'architecture.md', label: 'Kiến trúc hệ thống' },
  { file: 'references.md', label: 'Tài liệu tham khảo học thuật' },
];

const PIPELINE_STAGES = [
  {
    step: '01',
    title: 'Thu thập & Giới hạn tốc độ',
    detail: 'SSI FastConnect v3 (REST + Luồng trực tiếp) / NEO dự phòng · Giới hạn an toàn 5 lượt/giây',
  },
  {
    step: '02',
    title: 'Lưu trữ nguyên bản & Đối soát',
    detail: 'Lưu dữ liệu gốc nguyên vẹn kèm mã kiểm chứng toàn vẹn và thông số phiên',
  },
  {
    step: '03',
    title: 'Chuẩn hóa & Cờ chất lượng',
    detail: 'Gắn cờ phiên ATO/ATC, kiểm tra lệch múi giờ Việt Nam (UTC+7), loại bản ghi trùng',
  },
  {
    step: '04',
    title: 'Tổng hợp chỉ số vi cấu trúc',
    detail: 'Tổng hợp nhịp 5 giây & nến 1 phút · tính Spread, OBI, ILLIQ và độ sâu 3 bước giá',
  },
  {
    step: '05',
    title: 'Chỉ số LHS & Cảnh báo bất thường',
    detail: '5 cấu phần LHS (0–100) · Phát hiện đột biến đa nhịp ở 3 mức ưu tiên P1/P2/P3',
  },
  {
    step: '06',
    title: 'Ước tính chi phí khớp lệnh',
    detail: 'Quét sổ 3 bước giá + phần dư · tối ưu chia nhỏ 1/2/4/8/12 đợt kèm phí & thuế',
  },
  {
    step: '07',
    title: 'Kiểm chứng lịch sử độc lập',
    detail: 'Kiểm chứng cuốn chiếu qua từng phiên và đo lường độ tin cậy khoảng dự báo',
  },
];

export const MethodologyPage: React.FC = () => {
  const [selectedFile, setSelectedFile] = useState<string>(DOCS[0].file);
  const [html, setHtml] = useState<string>('');
  const [err, setErr] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    setErr('');
    fetch(`/api/docs/${encodeURIComponent(selectedFile)}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Không tải được tài liệu');
        return d;
      })
      .then((d) => {
        if (!cancelled) setHtml(d.html || '');
      })
      .catch((e) => {
        if (!cancelled) setErr(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile]);

  return (
    <div>
      <h2 className="page-subheader">
        Phương pháp &amp; giới hạn — toàn bộ công thức, ngưỡng và lý do
      </h2>
      <p className="page-caption">
        Tài liệu được viết thành các mục ngắn để tra cứu khi cần; các kết quả chính vẫn nằm ở từng
        màn hình phân tích.
      </p>

      <div className="card-panel" id="architecture-pipeline-card" style={{ marginBottom: 14 }}>
        <div className="narrative-head" style={{ marginBottom: 10 }}>
          <span className="narrative-badge">Kiến trúc hệ thống</span>
          <h4 className="narrative-title">
            Quy trình 7 bước từ dữ liệu sàn đến đánh giá kiểm chứng
          </h4>
        </div>
        <div className="arch-pipeline-grid">
          {PIPELINE_STAGES.map((st) => (
            <div key={st.step} className="arch-stage-card">
              <div className="arch-stage-num mono">{st.step}</div>
              <div className="arch-stage-title">{st.title}</div>
              <div className="arch-stage-desc">{st.detail}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ maxWidth: 420, marginBottom: 14 }}>
        <label className="field-label">Chọn mục tài liệu</label>
        <select
          className="select-input"
          value={selectedFile}
          onChange={(e) => setSelectedFile(e.target.value)}
        >
          {DOCS.map((d) => (
            <option key={d.file} value={d.file}>
              {d.label}
            </option>
          ))}
        </select>
      </div>

      <div className="card-panel">
        {err ? (
          <div className="callout warning">{err}</div>
        ) : (
          <div className="doc-markdown" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    </div>
  );
};
