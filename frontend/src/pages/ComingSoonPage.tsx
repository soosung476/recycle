/** 메뉴 화면 자리표시. 실제 화면은 S2 이후 스토리에서 만든다. */
export function ComingSoonPage({ title }: { title: string }) {
  return (
    <section className="page" aria-labelledby="coming-soon-title">
      <h1 id="coming-soon-title">{title}</h1>
      <p>준비 중인 화면입니다.</p>
    </section>
  );
}
