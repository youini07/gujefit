/**
 * [server/src/services/platforms/categoryMappers.ts]
 * 42개 표준 오픈마켓 카테고리 + 성별(남성/여성)을
 * 번개장터 프로상점 / 네이버 스마트스토어 / 카페24 표준 카테고리 코드로 변환하는 매퍼
 */

export interface PlatformCategoryCode {
  bunjangCode: string;
  bunjangLabel: string;
  naverCategoryId: string;
  naverLabel: string;
  cafe24CategoryNo: string;
}

export function resolvePlatformCategoryCodes(
  rawCategory: string,
  gender: string = '남성'
): PlatformCategoryCode {
  const cat = String(rawCategory || '').trim();
  const isFemale = String(gender || '').includes('여');

  // 원피스 / 스커트 (여성 전용)
  if (cat.startsWith('원피스') || cat.includes('스커트') || cat.includes('치마')) {
    if (cat.includes('스커트') || cat.includes('치마')) {
      return {
        bunjangCode: '310140010',
        bunjangLabel: '여성의류 > 치마',
        naverCategoryId: '50000807',
        naverLabel: '패션의류 > 여성의류 > 스커트',
        cafe24CategoryNo: '26',
      };
    }
    return {
      bunjangCode: '310150010',
      bunjangLabel: '여성의류 > 원피스',
      naverCategoryId: '50000808',
      naverLabel: '패션의류 > 여성의류 > 원피스',
      cafe24CategoryNo: '27',
    };
  }

  // 아우터
  if (cat.startsWith('아우터')) {
    if (cat.includes('패딩')) {
      return isFemale
        ? {
            bunjangCode: '310010010',
            bunjangLabel: '여성의류 > 패딩/점퍼',
            naverCategoryId: '50000815',
            naverLabel: '패션의류 > 여성의류 > 점퍼',
            cafe24CategoryNo: '24',
          }
        : {
            bunjangCode: '320010010',
            bunjangLabel: '남성의류 > 패딩/점퍼',
            naverCategoryId: '50000837',
            naverLabel: '패션의류 > 남성의류 > 점퍼',
            cafe24CategoryNo: '24',
          };
    }
    if (cat.includes('코트')) {
      return isFemale
        ? {
            bunjangCode: '310020010',
            bunjangLabel: '여성의류 > 코트',
            naverCategoryId: '50000813',
            naverLabel: '패션의류 > 여성의류 > 코트',
            cafe24CategoryNo: '24',
          }
        : {
            bunjangCode: '320020010',
            bunjangLabel: '남성의류 > 코트',
            naverCategoryId: '50000838',
            naverLabel: '패션의류 > 남성의류 > 코트',
            cafe24CategoryNo: '24',
          };
    }
    if (cat.includes('가디건')) {
      return isFemale
        ? {
            bunjangCode: '310060010',
            bunjangLabel: '여성의류 > 가디건',
            naverCategoryId: '50000806',
            naverLabel: '패션의류 > 여성의류 > 카디건',
            cafe24CategoryNo: '24',
          }
        : {
            bunjangCode: '320060010',
            bunjangLabel: '남성의류 > 가디건',
            naverCategoryId: '50000832',
            naverLabel: '패션의류 > 남성의류 > 카디건',
            cafe24CategoryNo: '24',
          };
    }
    return isFemale
      ? {
          bunjangCode: '310040010',
          bunjangLabel: '여성의류 > 자켓',
          naverCategoryId: '50000814',
          naverLabel: '패션의류 > 여성의류 > 재킷',
          cafe24CategoryNo: '24',
        }
      : {
          bunjangCode: '320040010',
          bunjangLabel: '남성의류 > 자켓',
          naverCategoryId: '50000836',
          naverLabel: '패션의류 > 남성의류 > 재킷',
          cafe24CategoryNo: '24',
        };
  }

  // 하의
  if (cat.startsWith('하의')) {
    if (cat.includes('데님') || cat.includes('청바지')) {
      return isFemale
        ? {
            bunjangCode: '310120010',
            bunjangLabel: '여성의류 > 청바지',
            naverCategoryId: '50000809',
            naverLabel: '패션의류 > 여성의류 > 청바지',
            cafe24CategoryNo: '26',
          }
        : {
            bunjangCode: '320120010',
            bunjangLabel: '남성의류 > 청바지',
            naverCategoryId: '50000835',
            naverLabel: '패션의류 > 남성의류 > 청바지',
            cafe24CategoryNo: '26',
          };
    }
    return isFemale
      ? {
          bunjangCode: '310110010',
          bunjangLabel: '여성의류 > 바지',
          naverCategoryId: '50000810',
          naverLabel: '패션의류 > 여성의류 > 바지',
          cafe24CategoryNo: '26',
        }
      : {
          bunjangCode: '320110010',
          bunjangLabel: '남성의류 > 바지',
          naverCategoryId: '50000834',
          naverLabel: '패션의류 > 남성의류 > 바지',
          cafe24CategoryNo: '26',
        };
  }

  // 신발
  if (cat.startsWith('신발')) {
    return {
      bunjangCode: '405010010',
      bunjangLabel: '신발 > 스니커즈',
      naverCategoryId: '50000788',
      naverLabel: '패션잡화 > 남성신발 > 스니커즈',
      cafe24CategoryNo: '28',
    };
  }

  // 가방
  if (cat.startsWith('가방')) {
    return {
      bunjangCode: '430010010',
      bunjangLabel: '가방/지갑 > 크로스백/숄더백',
      naverCategoryId: '50000641',
      naverLabel: '패션잡화 > 여성가방 > 크로스백',
      cafe24CategoryNo: '42',
    };
  }

  // 모자 / 액세서리
  if (cat.startsWith('모자') || cat.startsWith('액세서리')) {
    return {
      bunjangCode: '400080010',
      bunjangLabel: '패션액세서리 > 모자/잡화',
      naverCategoryId: '50000541',
      naverLabel: '패션잡화 > 모자 > 야구모자',
      cafe24CategoryNo: '43',
    };
  }

  // 기본 상의 세분화
  if (cat.includes('셔츠') || cat.includes('남방')) {
    return isFemale
      ? {
          bunjangCode: '310090010',
          bunjangLabel: '여성의류 > 셔츠/블라우스',
          naverCategoryId: '50000804',
          naverLabel: '패션의류 > 여성의류 > 블라우스/셔츠',
          cafe24CategoryNo: '25',
        }
      : {
          bunjangCode: '320090010',
          bunjangLabel: '남성의류 > 셔츠',
          naverCategoryId: '50000833',
          naverLabel: '패션의류 > 남성의류 > 셔츠/남방',
          cafe24CategoryNo: '25',
        };
  }
  if (cat.includes('니트') || cat.includes('스웨터')) {
    return isFemale
      ? {
          bunjangCode: '310050010',
          bunjangLabel: '여성의류 > 니트/스웨터',
          naverCategoryId: '50000805',
          naverLabel: '패션의류 > 여성의류 > 니트/스웨터',
          cafe24CategoryNo: '25',
        }
      : {
          bunjangCode: '320050010',
          bunjangLabel: '남성의류 > 니트/스웨터',
          naverCategoryId: '50000831',
          naverLabel: '패션의류 > 남성의류 > 니트/스웨터',
          cafe24CategoryNo: '25',
        };
  }
  if (cat.includes('맨투맨') || cat.includes('후드')) {
    return isFemale
      ? {
          bunjangCode: '310070010',
          bunjangLabel: '여성의류 > 맨투맨/후드티',
          naverCategoryId: '50000803',
          naverLabel: '패션의류 > 여성의류 > 티셔츠',
          cafe24CategoryNo: '25',
        }
      : {
          bunjangCode: '320070010',
          bunjangLabel: '남성의류 > 맨투맨/후드티',
          naverCategoryId: '50000830',
          naverLabel: '패션의류 > 남성의류 > 티셔츠',
          cafe24CategoryNo: '25',
        };
  }

  return isFemale
    ? {
        bunjangCode: '310080010',
        bunjangLabel: '여성의류 > 티셔츠',
        naverCategoryId: '50000803',
        naverLabel: '패션의류 > 여성의류 > 티셔츠',
        cafe24CategoryNo: '25',
      }
    : {
        bunjangCode: '320080010',
        bunjangLabel: '남성의류 > 티셔츠',
        naverCategoryId: '50000830',
        naverLabel: '패션의류 > 남성의류 > 티셔츠',
        cafe24CategoryNo: '25',
      };
}
