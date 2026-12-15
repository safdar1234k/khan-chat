// Keywords, built-in names and small snippets for languages that Monaco has colours for but no code intelligence.
// JavaScript, TypeScript, JSON, CSS and HTML already get their suggestions from Monaco itself.
const w = s => s.split(/\s+/).filter(Boolean);

export const KEYWORDS = {
  python: w(`False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield
    print len range int str float bool list dict set tuple open input type isinstance enumerate zip map filter sorted reversed sum min max abs round any all super self __init__ __name__ __main__ append extend items keys values format join split strip replace`),
  java: w(`abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record String System out println List ArrayList Map HashMap Set HashSet Optional Integer Boolean Object`),
  csharp: w(`abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while async await record Console WriteLine List Dictionary`),
  c: w(`auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while printf scanf malloc free sizeof NULL include define ifdef ifndef endif`),
  cpp: w(`alignas alignof and auto bool break case catch char class const constexpr continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public register return short signed sizeof static static_cast struct switch template this throw true try typedef typeid typename union unsigned using virtual void volatile while std string vector map set cout cin endl include define unique_ptr shared_ptr`),
  go: w(`break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota make new len cap append copy delete panic recover print println string int int64 float64 bool byte rune error fmt Println Printf Sprintf`),
  rust: w(`as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Vec String Option Some None Result Ok Err Box println format vec macro_rules i32 i64 u32 u64 usize f64 bool str`),
  php: w(`abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while yield true false null`),
  ruby: w(`alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield puts print require require_relative attr_accessor attr_reader attr_writer each map select reject lambda proc`),
  kotlin: w(`abstract as break by catch class companion const constructor continue crossinline data do else enum external false final finally for fun if import in infix init inline inner interface internal is lateinit noinline null object open operator out override package private protected public return sealed super suspend this throw true try typealias val var vararg when where while println`),
  swift: w(`associatedtype break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in init inout internal is let nil open operator private protocol public repeat rethrows return self static struct subscript super switch throw throws true try typealias var where while async await print`),
  dart: w(`abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield print String int double bool List Map Future`),
  lua: w(`and break do else elseif end false for function goto if in local nil not or repeat return then true until while print pairs ipairs require table string math os io type tostring tonumber`),
  shell: w(`if then else elif fi for while until do done case esac function in select time echo read exit return export local readonly shift source alias unset cd ls grep sed awk cat mkdir rm cp mv chmod chown curl wget sudo test true false`),
  powershell: w(`if else elseif switch foreach for while do until break continue function param return throw try catch finally begin process end Write-Host Write-Output Get-ChildItem Set-Location Get-Content Set-Content Remove-Item Copy-Item Move-Item New-Item Test-Path Invoke-WebRequest ForEach-Object Where-Object Select-Object`),
  bat: w(`echo set if else for goto call exit rem pause cd dir copy move del mkdir rmdir type start setlocal endlocal errorlevel exist not`),
  sql: w(`SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX VIEW JOIN INNER LEFT RIGHT OUTER FULL ON GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT UNION ALL AS AND OR NOT NULL IS IN LIKE BETWEEN EXISTS CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT COUNT SUM AVG MIN MAX`),
  r: w(`if else repeat while function for next break TRUE FALSE NULL NA Inf NaN library require print cat paste data.frame list vector c seq rep length nrow ncol apply sapply lapply`),
  perl: w(`if elsif else unless while until for foreach do last next redo return sub my our local use no package require print say push pop shift unshift keys values defined undef die eval`),
  yaml: w(`true false null yes no on off`),
  xml: [], markdown: [], ini: [], plaintext: [],
};

// [label, snippet body, description]
export const SNIPPETS = {
  python: [
    ['def', 'def ${1:name}(${2:args}):\n\t${0:pass}', 'function'],
    ['class', 'class ${1:Name}:\n\tdef __init__(self${2:, args}):\n\t\t${0:pass}', 'class'],
    ['for', 'for ${1:item} in ${2:items}:\n\t${0:pass}', 'for loop'],
    ['if', 'if ${1:condition}:\n\t${0:pass}', 'if'],
    ['ifelse', 'if ${1:condition}:\n\t${2:pass}\nelse:\n\t${0:pass}', 'if / else'],
    ['try', 'try:\n\t${1:pass}\nexcept ${2:Exception} as ${3:e}:\n\t${0:raise}', 'try / except'],
    ['with', 'with open(${1:"file.txt"}) as ${2:f}:\n\t${0:pass}', 'with open'],
    ['main', 'if __name__ == "__main__":\n\t${0:main()}', 'main guard'],
  ],
  java: [['main', 'public static void main(String[] args) {\n\t${0}\n}', 'main method'], ['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${0}\n}', 'for loop'], ['class', 'public class ${1:Name} {\n\t${0}\n}', 'class']],
  csharp: [['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++)\n{\n\t${0}\n}', 'for loop'], ['class', 'public class ${1:Name}\n{\n\t${0}\n}', 'class'], ['cw', 'Console.WriteLine(${0});', 'Console.WriteLine']],
  c: [['main', 'int main(int argc, char *argv[]) {\n\t${0}\n\treturn 0;\n}', 'main'], ['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${0}\n}', 'for loop']],
  cpp: [['main', 'int main() {\n\t${0}\n\treturn 0;\n}', 'main'], ['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${0}\n}', 'for loop'], ['cout', 'std::cout << ${0} << std::endl;', 'cout']],
  go: [['func', 'func ${1:name}(${2}) ${3} {\n\t${0}\n}', 'function'], ['iferr', 'if err != nil {\n\treturn ${0:err}\n}', 'error check'], ['for', 'for ${1:i} := 0; ${1:i} < ${2:n}; ${1:i}++ {\n\t${0}\n}', 'for loop']],
  rust: [['fn', 'fn ${1:name}(${2}) ${3:-> ()} {\n\t${0}\n}', 'function'], ['match', 'match ${1:value} {\n\t${2:_} => ${0},\n}', 'match'], ['impl', 'impl ${1:Type} {\n\t${0}\n}', 'impl']],
  php: [['function', 'function ${1:name}(${2}) {\n\t${0}\n}', 'function'], ['foreach', 'foreach (${1:$items} as ${2:$item}) {\n\t${0}\n}', 'foreach']],
  ruby: [['def', 'def ${1:name}\n\t${0}\nend', 'method'], ['each', '${1:items}.each do |${2:item}|\n\t${0}\nend', 'each']],
  shell: [['if', 'if [ ${1:condition} ]; then\n\t${0}\nfi', 'if'], ['for', 'for ${1:i} in ${2:list}; do\n\t${0}\ndone', 'for loop']],
  sql: [['select', 'SELECT ${1:*}\nFROM ${2:table}\nWHERE ${0:condition};', 'select']],
};
