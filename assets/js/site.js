(() => {
  const path = location.pathname;
  const marker = '/ohisama-game-club/';
  const base = path.includes(marker) ? marker : '/';
  const url = p => base + p.replace(/^\/+/, '');
  const page = document.body.dataset.page || '';
  const xUrl = 'https://x.com/ohisamagamebu';

  const header = document.getElementById('site-header');
  const footer = document.getElementById('site-footer');
  if (header) header.innerHTML = `
    <header class="site-header"><a class="brand" href="${url('')}"><span class="brand-sun">☀</span><span>おひさまゲーム部<small>OHISAMA GAMING CLUB</small></span></a>
    <button class="menu-toggle" aria-label="メニューを開く" aria-expanded="false">☰</button>
    <nav class="nav"><a href="${url('')}">HOME</a><a href="${url('about/')}">ABOUT</a><a href="${url('member/')}">MEMBER</a><a href="${url('news/')}">NEWS</a><a href="${url('blog/')}">BLOG</a><a href="${url('sponsor/')}">SPONSOR</a><a href="${url('contact/')}">CONTACT</a></nav></header>`;
  if (footer) footer.innerHTML = `<footer class="site-footer"><div class="wrap footer-main"><div><a class="footer-brand" href="${url('')}">☀ おひさまゲーム部</a><p>緩く、楽しく。</p><small>OHISAMA GAMING CLUB</small></div><nav><a href="${url('')}">HOME</a><a href="${url('about/')}">ABOUT</a><a href="${url('member/')}">MEMBER</a><a href="${url('news/')}">NEWS</a><a href="${url('sponsor/')}">SPONSOR</a><a href="${url('contact/')}">CONTACT</a><a href="${xUrl}" target="_blank" rel="noopener">OFFICIAL X ↗</a></nav></div><div class="footer-bottom">© OHISAMA GAMING CLUB <span>ONE TEAM. ONE SUN.</span></div></footer>`;

  const toggle = document.querySelector('.menu-toggle');
  const nav = document.querySelector('.nav');
  if (toggle && nav) toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  nav?.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
    nav.classList.remove('open'); toggle?.setAttribute('aria-expanded', 'false');
  }));

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dateFmt = d => (d || '').replaceAll('-', '.');
  const imageUrl = value => {
    try {
      const parsed = new URL(String(value || ''), location.origin);
      return parsed.protocol === 'https:' || parsed.origin === location.origin ? parsed.href : '';
    } catch { return ''; }
  };
  const externalHttpsUrl = value => {
    try {
      const parsed = new URL(String(value || ''));
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
    } catch { return ''; }
  };
  const articleUrl = id => url(`news/detail/?id=${encodeURIComponent(id)}`);
  const memberUrl = id => url(`member/profile/?id=${encodeURIComponent(id)}`);
  const categoryLabel = key => ({event:'大会・イベント',info:'チームからのお知らせ',report:'活動レポート'}[key] || 'お知らせ');

  Promise.all([
    fetch(url('data/news.json')).then(r => r.json()).catch(() => []),
    fetch(url('data/members.json')).then(r => r.json()).catch(() => []),
    fetch(url('data/blog.json?v=20261228-2'), { cache: 'no-store' }).then(r => r.json()).catch(() => []),
    fetch(url('data/blog-config.json'), { cache: 'no-store' }).then(r => r.json()).catch(() => ({ apiBaseUrl: '' }))
   ]).then(async ([news, staticMembers, staticBlogs, blogConfig]) => {
    let members = staticMembers;
    let blogs = staticBlogs;
    let blogApiHasMore = false;
    let blogApiLoading = false;
    const blogApiBase = String(blogConfig.apiBaseUrl || '').replace(/\/+$/, '');
    if(blogApiBase){
      try{
        const response=await fetch(blogApiBase+'/api/members',{cache:'no-store'});
        if(!response.ok)throw new Error('Members API returned '+response.status);
        const payload=await response.json();
        if(Array.isArray(payload.items))members=payload.items;
      }catch(error){
        console.warn('[members] API unavailable; using static directory.',error);
        members=staticMembers;
      }
    }
    const mapBlogApiPost = post => {
      const published = new Date(post.publishedAt);
      return {
        id: post.id,
        title: post.title,
        summary: post.summary || '',
        author: post.author || 'おひさまゲーム部',
        authorId: post.authorId || '',
        official: post.official === true,
        date: Number.isNaN(published.getTime()) ? '' : published.toISOString().slice(0, 10),
        time: Number.isNaN(published.getTime()) ? '' : published.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' }),
        images: Array.isArray(post.images) ? post.images : [],
        image: post.images?.[0]?.url || '',
        visual: post.official ? '☀️' : '🎮',
        authorIcon: post.official ? '☀️' : '🎮',
        body: []
      };
    };
    if (blogApiBase) {
      try {
        const response = await fetch(blogApiBase + '/api/blogs?limit=50&offset=0', { cache: 'no-store' });
        if (!response.ok) throw new Error('Blog API returned ' + response.status);
        const payload = await response.json();
        const items = Array.isArray(payload.items) ? payload.items : [];
        blogs = items.map(mapBlogApiPost);
        blogApiHasMore = items.length === 50;
      } catch (error) {
        console.warn('[blog] API unavailable; using static archive.', error);
        blogs = staticBlogs;
        blogApiHasMore = false;
      }
    }
    news.sort((a,b) => b.date.localeCompare(a.date));
    const partners = []; // スポンサーが決まったらここに追加
    const partnerHTML = partners.length ? partners.map(p => { const href=externalHttpsUrl(p.url); return href ? `<a class="partner-logo" href="${esc(href)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : `<span class="partner-logo">${esc(p.name)}</span>`; }).join('') : '<span class="partner-empty">パートナー情報は決まり次第掲載します ☀</span>';

    const partnerTop = document.getElementById('partner-logos');
    if (partnerTop) partnerTop.innerHTML = partnerHTML;
    const sponsorHTML = partners.length ? partners.map(p=>{ const href=externalHttpsUrl(p.url); return `<article class="sponsor-card"><div class="sponsor-logo">${esc(p.logo || '☀')}</div><h3>${esc(p.name)}</h3><p>${esc(p.description || '')}</p>${href ? `<a class="text-link" href="${esc(href)}" target="_blank" rel="noopener">公式サイト →</a>` : ''}</article>`; }).join('') : '<article class="sponsor-card sponsor-empty"><div class="sponsor-logo">☀</div><h3>SUPPORTING OUR COMMUNITY</h3><p>おひさまゲーム部の活動を応援してくださるスポンサー・パートナーを募集しています。</p><a class="text-link" href="'+url('sponsor/')+'">スポンサーについて →</a></article>';
    ['sponsor-cards','sponsor-page-grid'].forEach(id => { const el=document.getElementById(id); if(el) el.innerHTML=sponsorHTML; });

    const featured = news.filter(n => n.featured !== false).slice(0,5);
    const slides = document.getElementById('featured-slides');
    const dots = document.getElementById('slide-dots');
    if (slides) {
      slides.innerHTML = featured.map((n,i) => `<a class="topic-slide ${i===0?'active':''}" href="${articleUrl(n.id)}" data-slide="${i}"><div class="topic-art"><span>${esc(n.visual || '☀️')}</span><i>OHISAMA TOPICS</i></div><div class="topic-copy"><span class="news-tag">${esc(n.category || categoryLabel(n.categoryKey))}</span><time>${dateFmt(n.date)}</time><h3>${esc(n.title)}</h3><p>${esc(n.summary)}</p><b>記事を読む →</b></div></a>`).join('') || '<div class="empty-state">最新トピックスを準備中です。</div>';
      if (dots) dots.innerHTML = featured.map((_,i)=>`<button class="dot ${i===0?'active':''}" aria-label="${i+1}番目のトピック" data-dot="${i}"></button>`).join('');
      let current=0, timer=null;
      const show = i => {
        if (!featured.length) return;
        current=(i+featured.length)%featured.length;
        slides.querySelectorAll('.topic-slide').forEach((s,j)=>s.classList.toggle('active',j===current));
        dots?.querySelectorAll('.dot').forEach((d,j)=>d.classList.toggle('active',j===current));
      };
      const restart=()=>{ if(timer) clearInterval(timer); if(featured.length>1) timer=setInterval(()=>show(current+1),6000); };
      document.getElementById('slide-prev')?.addEventListener('click',()=>{show(current-1);restart();});
      document.getElementById('slide-next')?.addEventListener('click',()=>{show(current+1);restart();});
      dots?.addEventListener('click',e=>{const b=e.target.closest('[data-dot]');if(b){show(Number(b.dataset.dot));restart();}});
      restart();
    }

    const newsCard = n => `<a class="news-card" href="${articleUrl(n.id)}"><div class="news-art">${esc(n.visual || '☀️')}</div><div class="news-card-body"><div class="news-meta"><span class="news-tag">${esc(n.category || categoryLabel(n.categoryKey))}</span><time>${dateFmt(n.date)}</time></div><h3>${esc(n.title)}</h3><p>${esc(n.summary)}</p><b>READ MORE →</b></div></a>`;
    const homeNews = document.getElementById('home-news');
    if (homeNews) homeNews.innerHTML = news.slice(0,5).map(n=>`<a class="news-row" href="${articleUrl(n.id)}"><span class="news-tag">${esc(n.category || categoryLabel(n.categoryKey))}</span><span class="news-row-title">${esc(n.title)}</span><time>${dateFmt(n.date)}</time><b>→</b></a>`).join('') || '<p class="empty-state">ニュースを準備中です。</p>';

    const newsGrid = document.getElementById('news-grid');
    if (newsGrid) {
      const render = filter => { const list = filter==='all' ? news : news.filter(n=>n.categoryKey===filter); newsGrid.innerHTML=list.map(newsCard).join('') || '<p class="empty-state">このカテゴリーの記事はまだありません。</p>'; };
      render('all');
      document.getElementById('news-filters')?.addEventListener('click',e=>{const b=e.target.closest('[data-filter]');if(!b)return;document.querySelectorAll('.filter').forEach(x=>x.classList.toggle('active',x===b));render(b.dataset.filter);});
    }

    if (page==='news-detail') {
      const id = new URLSearchParams(location.search).get('id');
      const n = news.find(x=>x.id===id) || news[0];
      const article = document.getElementById('news-article');
      if (article && n) article.innerHTML = `<div class="article-head"><span class="news-tag">${esc(n.category || categoryLabel(n.categoryKey))}</span><time>${dateFmt(n.date)}</time><h1>${esc(n.title)}</h1><p>${esc(n.summary)}</p></div><div class="article-art">${esc(n.visual || '☀️')}</div><div class="article-body">${(n.body||[]).map(p=>`<p>${esc(p)}</p>`).join('')}</div><a class="btn btn-outline" href="${url('news/')}">← NEWS一覧へ戻る</a>`;
      else if(article) article.innerHTML='<p class="empty-state">記事が見つかりませんでした。</p><a href="'+url('news/')+'">NEWS一覧へ</a>';
    }


    blogs.sort((a,b) => b.date.localeCompare(a.date));
    const blogUrl = id => url(`blog/detail/?id=${encodeURIComponent(id)}`);
    const blogCard = (b,i) => `<a class="blog-card ${b.official?'blog-card-official':'blog-card-member'}" href="${blogUrl(b.id)}"><div class="blog-photo">${imageUrl(b.image) ? `<img src="${esc(imageUrl(b.image))}" alt="${esc(b.title)}">` : `<span>${esc(b.visual || '☀️')}</span>`}<span class="blog-author-icon">${esc(b.authorIcon || '☀️')}</span></div><div class="blog-card-info"><div class="blog-author-name">${esc(b.author || 'おひさまゲーム部')}</div><span class="blog-type-label">${b.official?'OFFICIAL BLOG':'MEMBER BLOG'}</span><h3>${esc(b.title)}</h3><time class="blog-date">${dateFmt(b.date)}${b.time ? ' '+esc(b.time) : ''}</time></div></a>`;
    const homeBlog=document.getElementById('home-blog');
    // ホームの5枠目は公式ブログ専用。official:true の記事を最新順で固定表示する。
    const officialBlogs=blogs.filter(b=>b.official);
    const memberBlogs=blogs.filter(b=>!b.official);
    const officialBlog=officialBlogs[0];
    const officialCard=officialBlog
      ? blogCard(officialBlog,4)
      : '<a class="blog-card blog-card-official" href="'+url('blog/')+'"><div class="blog-photo"><span>☀️</span></div><div class="blog-card-info"><h3>おひさまゲーム部 公式ブログ</h3><div class="blog-author"><span class="blog-author-icon">☀️</span><span>公式</span></div></div></a>';
    if(homeBlog) homeBlog.innerHTML=memberBlogs.slice(0,3).map(blogCard).join('')+officialCard;
    const blogGrid=document.getElementById('blog-grid');
    const latestBlog=document.getElementById('blog-latest');
    const memberList=document.getElementById('blog-member-list');
    const memberFilter=document.getElementById('blog-member-filter');
    const normalizeName = value => String(value || '').replace(/\\s/g,'').replace(/0+(\\d+)/g,'$1');
    const matchesMember = (blog, member) => blog.authorId===member.id || normalizeName(blog.author)===normalizeName(member.name);
    const blogImage = b => imageUrl(b.image) ? `<img src="${esc(imageUrl(b.image))}" alt="${esc(b.title)}">` : `<span>${esc(b.visual || '☀️')}</span>`;
    const blogArchiveCard = b => `<a class="blog-archive-card" href="${blogUrl(b.id)}"><div class="blog-archive-photo">${blogImage(b)}<span class="blog-archive-avatar">${esc(b.authorIcon || '☀️')}</span></div><div class="blog-archive-copy"><span class="blog-archive-author">${esc(b.author || 'おひさまゲーム部')}</span><h3>${esc(b.title)}</h3><time>${dateFmt(b.date)}${b.time ? ' '+esc(b.time) : ''}</time></div></a>`;
    let blogArchivePage = 1;
    let selectedBlogArchive = 'all';
    let blogSearchQuery = '';
    let currentArchiveFilteredCount = 0;
    const blogSearchInput = document.getElementById('blog-search');
    const blogResultCount = document.getElementById('blog-result-count');
    const renderBlogArchive = (selected, resetPage = true) => {
      if(resetPage) blogArchivePage = 1;
      selectedBlogArchive = selected;
      let filtered = blogs;
      if(selected==='official') filtered=blogs.filter(b=>b.official);
      else if(selected!=='all') {
        const member=members.find(m=>m.id===selected);
        filtered=member ? blogs.filter(b=>!b.official && matchesMember(b,member)) : [];
      }
      if(blogSearchQuery){
        const query=blogSearchQuery.toLocaleLowerCase('ja');
        filtered=filtered.filter(b=>[b.title,b.summary,b.author].some(value=>String(value||'').toLocaleLowerCase('ja').includes(query)));
      }
      currentArchiveFilteredCount=filtered.length;
      if(blogResultCount) blogResultCount.textContent=blogSearchQuery ? `検索結果：${filtered.length}件${blogApiHasMore?'（読み込み済み）':''}` : `全${filtered.length}件${blogApiHasMore?'以上':''}`;
      if(latestBlog) {
        const latest=filtered[0];
        latestBlog.innerHTML=latest ? `<a class="blog-feature" href="${blogUrl(latest.id)}"><div class="blog-feature-photo">${blogImage(latest)}</div><div class="blog-feature-copy"><p class="eyebrow">${latest.official?'OFFICIAL BLOG':'MEMBER BLOG'}</p><h3>${esc(latest.title)}</h3><p>${esc(latest.summary || '')}</p><div class="blog-feature-meta"><span>${esc(latest.author || 'おひさまゲーム部')}</span><time>${dateFmt(latest.date)}</time></div><b>記事を読む →</b></div></a>` : '<p class="empty-state">このメンバーのブログはまだありません。</p>';
      }
      if(blogGrid) blogGrid.innerHTML=filtered.slice(0,blogArchivePage*10).map(blogArchiveCard).join('') || (blogSearchQuery ? '<p class="empty-state">検索条件に一致するブログはありません。</p>' : '<p class="empty-state">ブログ記事を準備中です。</p>');
      const loadMore=document.getElementById('blog-load-more');
      if(loadMore){
        const remaining=Math.max(0,filtered.length-blogArchivePage*10);
        loadMore.hidden=remaining===0 && !blogApiHasMore;
        loadMore.textContent=remaining ? `もっと見る（残り${remaining}件）` : blogApiHasMore ? 'さらに記事を読み込む' : 'すべて表示しました';
      }
    };
    if(memberFilter) {
      memberFilter.innerHTML='<option value="all">すべてのブログ</option><option value="official">おひさまゲーム部 公式</option>'+members.map(m=>`<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
      memberFilter.addEventListener('change',()=>renderBlogArchive(memberFilter.value));
    }
    blogSearchInput?.addEventListener('input',()=>{
      blogSearchQuery=blogSearchInput.value.trim();
      renderBlogArchive(selectedBlogArchive);
    });
    renderBlogArchive('all');
    document.getElementById('blog-load-more')?.addEventListener('click',async()=>{
      const button=document.getElementById('blog-load-more');
      if(blogApiLoading)return;
      if(blogApiBase && blogApiHasMore && blogArchivePage*10>=currentArchiveFilteredCount){
        blogApiLoading=true;
        if(button){button.disabled=true;button.textContent='読み込み中…';}
        try{
          const response=await fetch(blogApiBase+'/api/blogs?limit=50&offset='+blogs.length,{cache:'no-store'});
          if(!response.ok)throw new Error('Blog API returned '+response.status);
          const payload=await response.json();
          const items=Array.isArray(payload.items)?payload.items:[];
          blogs.push(...items.map(mapBlogApiPost));
          blogApiHasMore=items.length===50;
        }catch(error){
          console.warn('[blog] Failed to load next archive page.',error);
          if(button){button.disabled=false;button.textContent='読み込みに失敗しました。再試行';}
          return;
        }finally{blogApiLoading=false;}
        if(button)button.disabled=false;
      }
      blogArchivePage+=1;
      renderBlogArchive(selectedBlogArchive,false);
    });
    if(memberList) memberList.innerHTML='<button class="blog-member-chip active" type="button" data-member="all"><span>☀️</span>すべて</button><button class="blog-member-chip" type="button" data-member="official"><span>📣</span>公式</button>'+members.map(m=>`<button class="blog-member-chip" type="button" data-member="${esc(m.id)}"><span>${esc(m.icon || '☀️')}</span>${esc(m.name)}</button>`).join('');
    memberList?.addEventListener('click',e=>{const b=e.target.closest('[data-member]');if(!b)return;const value=b.dataset.member;if(memberFilter)memberFilter.value=value;memberList.querySelectorAll('.blog-member-chip').forEach(x=>x.classList.toggle('active',x===b));renderBlogArchive(value);document.querySelector('.blog-latest-section')?.scrollIntoView({behavior:'smooth',block:'start'});});
    const trackBlogView = identifier => {
      if(!blogApiBase)return;
      let visitorId='';
      try{
        visitorId=sessionStorage.getItem('ohisama-blog-view-session')||'';
        if(!visitorId){
          visitorId=crypto.randomUUID();
          sessionStorage.setItem('ohisama-blog-view-session',visitorId);
        }
      }catch{
        try{visitorId=crypto.randomUUID();}catch{return;}
      }
      fetch(blogApiBase+'/api/blogs/'+encodeURIComponent(identifier)+'/view',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({visitorId}),
        keepalive:true
      }).catch(error=>console.warn('[blog] View tracking unavailable.',error));
    };

    if(page==='blog-detail'){
      const id=new URLSearchParams(location.search).get('id');
      const localBlog=blogs.find(x=>x.id===id);
      const el=document.getElementById('blog-article');
      const renderBlogArticle=b=>{
        if(!el) return;
        if(!b){el.innerHTML='<p class="empty-state">記事が見つかりませんでした。</p><a href="'+url('blog/')+'">BLOG一覧へ</a>';return;}
        const paragraphs=Array.isArray(b.body)?b.body:String(b.body||'').split(/\n\s*\n/).filter(Boolean);
        const images=(b.images||[]).map(image=>imageUrl(image.url)).filter(Boolean);
        if(!images.length&&imageUrl(b.image)) images.push(imageUrl(b.image));
        const imageHtml=images.length
          ? '<div class="article-art"><img src="'+esc(images[0])+'" alt="'+esc(b.title)+'"></div>'+images.slice(1).map(src=>'<div class="article-art article-extra-image"><img src="'+esc(src)+'" alt="'+esc(b.title)+'"></div>').join('')
          : '<div class="article-art">'+esc(b.visual||'☀️')+'</div>';
        el.innerHTML='<article class="article"><div class="article-head"><p class="eyebrow">'+(b.official?'OFFICIAL BLOG':'MEMBER BLOG')+'</p><h1>'+esc(b.title)+'</h1><p>'+esc(b.author||'おひさまゲーム部')+' ・ '+dateFmt(b.date)+'</p></div>'+imageHtml+'<div class="article-body">'+paragraphs.map(p=>'<p>'+esc(p)+'</p>').join('')+'</div><a class="btn btn-outline" href="'+url('blog/')+'">← BLOG一覧へ戻る</a></article>';
      };
      if(blogApiBase){
        fetch(blogApiBase+'/api/blogs/'+encodeURIComponent(id),{cache:'no-store'})
          .then(response=>response.ok?response.json():null)
          .then(post=>{
            if(!post){renderBlogArticle(localBlog);return;}
            trackBlogView(id);
            const published=new Date(post.publishedAt);
            renderBlogArticle({
              ...post,
              date:Number.isNaN(published.getTime())?'':published.toISOString().slice(0,10),
              official:post.official===true,
              images:Array.isArray(post.images)?post.images:[],
              body:post.body||''
            });
          })
          .catch(()=>renderBlogArticle(localBlog));
      }else renderBlogArticle(localBlog);
    }

    const memberCard = m => `<a class="member-card" href="${memberUrl(m.id)}"><span class="member-avatar">${esc(m.icon || '☀️')}</span><b>${esc(m.name)}</b></a>`;
    const memberGrid = document.getElementById('member-grid');
    if(memberGrid) memberGrid.innerHTML=members.map(memberCard).join('');
    const preview = document.getElementById('member-preview');
    if(preview) preview.innerHTML=members.slice(0,4).map(memberCard).join('');

    if(page==='member-profile'){
      const id=document.body.dataset.memberId || new URLSearchParams(location.search).get('id');
      const m=members.find(x=>x.id===id);
      const el=document.getElementById('member-profile');
      if(el && m) {
        const socials=[externalHttpsUrl(m.x)?`<a class="btn btn-outline" href="${esc(externalHttpsUrl(m.x))}" target="_blank" rel="noopener">X ↗</a>`:'',externalHttpsUrl(m.youtube)?`<a class="btn btn-outline" href="${esc(externalHttpsUrl(m.youtube))}" target="_blank" rel="noopener">YouTube ↗</a>`:'',(m.links||[]).filter(l=>externalHttpsUrl(l.url)).map(l=>`<a class="btn btn-outline" href="${esc(externalHttpsUrl(l.url))}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join('')].join('');
        el.innerHTML=`<article class="profile-card"><div class="profile-top"><span class="profile-avatar">${esc(m.icon||'☀️')}</span><div><p class="eyebrow">OHISAMA GAMING CLUB MEMBER</p><h1>${esc(m.name)}</h1><p>${esc(m.nickname||'')}</p></div></div><div class="profile-fields"><div><small>好きなゲーム</small><b>${esc(m.games)}</b></div><div><small>趣味</small><b>${esc(m.hobbies)}</b></div><div><small>得意なこと</small><b>${esc(m.skills)}</b></div></div><div class="profile-bio"><h2>SELF INTRODUCTION</h2><p>${esc(m.bio)}</p></div><div class="profile-social">${socials || '<p class="muted">SNSリンクは本人の了承を得て掲載します。</p>'}</div></article><div class="center back-link"><a class="btn btn-outline" href="${url('member/')}">← メンバー一覧へ戻る</a></div>`;
      } else if(el) el.innerHTML='<p class="empty-state">プロフィールが見つかりません。</p>';
    }
  });
})();
