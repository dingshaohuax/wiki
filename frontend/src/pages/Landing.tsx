const art = '/covers/landing/'

export function LandingHero({ preview }: { preview?: boolean }) {
  const Heading = preview ? 'strong' : 'h1'
  return <section className="landing-hero">
    <Heading><span>Wiki</span>，为每一个人提供优秀的<br />文档和知识库工具</Heading>
    <img alt="" width="2560" height="1182" fetchPriority="high"
      src={art + 'book.avif'} />
  </section>
}

export default function Landing() {
  return <main className="wrap landing">
    <LandingHero />
    <section className="landing-writing">
      <div>
        <h2>特色能力</h2>
        <p>用专业好用的编辑器与知识库，像书一样构建你的个人笔记和知识管理体系，释放每一个人的创造性</p>
      </div>
      <img src={art + 'write.avif'} alt="" width="1340" height="1000" loading="lazy" />
    </section>
    <section className="landing-story">
      <h2>我们正在<span>塑造</span><br />新一代知识构建与分享工具</h2>
      <p>Wiki诞生伊始，只是希望能给工程师提供一个好用的工具用来写技术文档，但在产品研发的过程中，我们发现其实身边的每个人、每个团队都有很多知识，但一直以来缺少一个好用的工具，让这些知识不只是留在每个人的大脑或电脑里，还可以被方便地记录、分享和交流。</p>
      <p>带着这颗初心，我们觉得Wiki不应止步于服务工程师，应该致力于为每个人和团队提供一款顺手的工具，让知识能得以记录、沉淀和交流，让人们可以在「Wiki」中平等快乐地创作和交流知识。</p>
      <div className="landing-pair">
        <img src={art + 'study.avif'} alt="" width="1100" height="464" loading="lazy" />
        <img src={art + 'teach.avif'} alt="" width="1100" height="464" loading="lazy" />
      </div>
    </section>
    <section>
      <h2>我们希望</h2>
      <p>每一个人和团队，可以将自己的学习、记录、思考和创作，有机的整合在一起，形成有生命力的独特景观，<b>让再小的个体也可以拥有自己的数字花园</b>。</p>
      <img src={art + 'together.avif'} alt="" width="2560" height="1091" loading="lazy" />
    </section>
  </main>
}
