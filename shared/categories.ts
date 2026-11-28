/**
 * [shared/categories.ts]
 * 프론트엔드(스튜디오 드롭다운 · 쇼핑몰별 게시 위치 미리보기)와 백엔드가 공유하는
 * 42개 표준 오픈마켓 카테고리 및 마켓별 실제 매핑 경로 유틸리티
 */

export const STANDARD_CATEGORIES = [
  '상의 > 반팔티',
  '상의 > 긴팔티',
  '상의 > 맨투맨/스웨트셔츠',
  '상의 > 후드티',
  '상의 > 셔츠/남방',
  '상의 > 니트/스웨터',
  '상의 > 슬리브리스(나시)',
  '아우터 > 바람막이 / 윈드브레이커',
  '아우터 > 져지',
  '아우터 > 자켓',
  '아우터 > 가디건',
  '아우터 > 코트',
  '아우터 > 패딩/푸퍼',
  '아우터 > 점퍼/블루종',
  '아우터 > 조끼/베스트',
  '아우터 > 플리스/뽀글이',
  '하의 > 데님/청바지',
  '하의 > 면바지/치노팬츠',
  '하의 > 슬랙스',
  '하의 > 트레이닝팬츠/스웨트팬츠',
  '하의 > 반바지/쇼츠',
  '하의 > 스커트/치마 (여성)',
  '원피스 > 미니 원피스',
  '원피스 > 미디/롱 원피스',
  '원피스 > 투피스 세트',
  '신발 > 스니커즈/운동화',
  '신발 > 구두/로퍼',
  '신발 > 부츠/워커',
  '신발 > 샌들/슬리퍼',
  '가방 > 백팩',
  '가방 > 크로스백',
  '가방 > 숄더백',
  '가방 > 토트백',
  '가방 > 에코백',
  '가방 > 클러치/파우치',
  '액세서리 > 목걸이/팔찌/반지',
  '액세서리 > 안경/선글라스',
  '액세서리 > 지갑/벨트',
  '액세서리 > 넥타이',
  '모자 > 캡',
  '모자 > 비니',
  '모자 > 버킷햇',
] as const;

export function getChannelPlacementPreview(rawCategory: string, genderOrTarget: string = '남성') {
  const cat = String(rawCategory || '').trim();
  const isFemale = String(genderOrTarget || '').includes('여');
  const genderPrefix = isFemale ? '여성의류' : '남성의류';

  if (cat.startsWith('원피스') || cat.includes('스커트') || cat.includes('치마')) {
    return {
      bunjang: cat.includes('스커트') || cat.includes('치마') ? '여성의류 > 치마 (310140010)' : '여성의류 > 원피스 (310150010)',
      naver: cat.includes('스커트') || cat.includes('치마') ? '패션의류 > 여성의류 > 스커트' : '패션의류 > 여성의류 > 원피스',
      cafe24: '자사몰 > DRESS / SKIRT',
      gujero: `구제로 > WOMEN > ${cat.split('>')[1]?.trim() || '원피스'}`,
    };
  }
  if (cat.startsWith('아우터')) {
    const sub = cat.split('>')[1]?.trim() || '자켓';
    return {
      bunjang: `${genderPrefix} > ${sub} (${isFemale ? '310040010' : '320040010'})`,
      naver: `패션의류 > ${genderPrefix} > 재킷/점퍼/아우터`,
      cafe24: '자사몰 > OUTER (24)',
      gujero: `구제로 > ${isFemale ? 'WOMEN' : 'MEN'} > OUTER > ${sub}`,
    };
  }
  if (cat.startsWith('하의')) {
    const sub = cat.split('>')[1]?.trim() || '바지';
    return {
      bunjang: `${genderPrefix} > ${sub} (${isFemale ? '310110010' : '320110010'})`,
      naver: `패션의류 > ${genderPrefix} > 바지/청바지`,
      cafe24: '자사몰 > BOTTOM (26)',
      gujero: `구제로 > ${isFemale ? 'WOMEN' : 'MEN'} > BOTTOM > ${sub}`,
    };
  }
  if (cat.startsWith('신발')) {
    return {
      bunjang: '신발 > 스니커즈/구두 (405010010)',
      naver: '패션잡화 > 신발 > 스니커즈',
      cafe24: '자사몰 > SHOES (28)',
      gujero: '구제로 > ACC/SHOES > 신발',
    };
  }
  if (cat.startsWith('가방') || cat.startsWith('모자') || cat.startsWith('액세서리')) {
    return {
      bunjang: '가방/패션액세서리 > 잡화 (400080010)',
      naver: '패션잡화 > 가방/모자/벨트',
      cafe24: '자사몰 > BAG & ACC (42)',
      gujero: `구제로 > ACC > ${cat.split('>')[1]?.trim() || '잡화'}`,
    };
  }

  const sub = cat.split('>')[1]?.trim() || '티셔츠';
  return {
    bunjang: `${genderPrefix} > ${sub} (${isFemale ? '310080010' : '320080010'})`,
    naver: `패션의류 > ${genderPrefix} > 상의/${sub}`,
    cafe24: '자사몰 > TOP (25)',
    gujero: `구제로 > ${isFemale ? 'WOMEN' : 'MEN'} > TOP > ${sub}`,
  };
}
